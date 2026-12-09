import { createHash } from "node:crypto";
import type { ResourceCandidate, ResourceSnapshot, ResourceType } from "./domain.js";
import type { ResourceProvider, ResourceSearchInput } from "./ports.js";
import { externalService, externalServiceFetch, type ExternalServiceConfig, type ExternalServiceId } from "./external-services.js";
import { resolveRe0ResourceConfig } from "./re0-oauth.js";
import { normalizeResourceType, PanSouResourceProvider } from "./pansou-provider.js";
import { mergeSourceHealth, type SourceHealth } from "./resource-source-health.js";

type MetadataSource = "re0" | "nullbr";
type Media = NonNullable<ResourceSearchInput["media"]>;
type Fact = { title: string; url: string; type: ResourceType; password: string; datetime: string };
type Result = { facts: Fact[]; health: SourceHealth[] };
type ReadJson = (id: ExternalServiceId, url: string, init: RequestInit) => Promise<unknown>;
const record = (v: unknown): Record<string, unknown> => v !== null && typeof v === "object" && !Array.isArray(v) ? v as Record<string, unknown> : {};
const str = (v: unknown): string => typeof v === "string" ? v.trim() : "";
const array = (v: unknown): unknown[] => { if (!Array.isArray(v)) throw Error("INVALID_RESOURCE_RESPONSE"); return v; };
const endpoint = (cfg: ExternalServiceConfig, path: string): string => cfg.endpoint.replace(/\/+$/, "") + path;
const timeout = 15_000;

async function defaultRead(id: ExternalServiceId, url: string, init: RequestInit): Promise<unknown> {
  const response = await externalServiceFetch(id, url, { ...init, signal: AbortSignal.timeout(timeout) });
  if (!response.ok) { await response.body?.cancel().catch(() => undefined); throw Error("RESOURCE_UPSTREAM_HTTP_" + response.status); }
  return response.json();
}
function fact(raw: unknown, allowed: ReadonlySet<ResourceType>, urlField: string, titleField: string): Fact | undefined {
  const row = record(raw);
  const url = str(row[urlField]);
  const title = str(row[titleField]);
  if (!url || !title || url.length > 8192) return undefined;
  const type = normalizeResourceType("", url);
  if (!type || !allowed.has(type) || (type === "magnet" && !/^magnet:\?[^\s]*xt=urn:btih:[a-z0-9]+/i.test(url))) return undefined;
  return { title: title.slice(0, 1024), url, type, password: str(row["access_code"]), datetime: str(row["created_at"]) };
}

/** A run's exact media identity is supplied by the orchestrator, never guessed
 * from an AI keyword. No request is made without an opted-in instance setting. */
export class MetadataResourceProvider implements ResourceProvider {
  private readonly allowed: ReadonlySet<ResourceType>;
  private readonly cache = new Map<string, { until: number; value: Promise<Result> }>();
  constructor(private readonly id: MetadataSource, allowedTypes: readonly ResourceType[], private readonly read: ReadJson = defaultRead) {
    this.allowed = new Set(allowedTypes);
  }
  async search(input: ResourceSearchInput): Promise<ResourceSnapshot> {
    const media = input.media;
    const config = this.id==="re0"&&media&&Number.isSafeInteger(media.tmdbId)&&media.tmdbId>0?await resolveRe0ResourceConfig():await externalService(this.id);
    let result: Result;
    if (!config?.enabled || !config.endpoint || !config.secret || !config.secondarySecret) {
      result = { facts: [], health: [{ source: this.id, status: "unreachable" }] };
    } else if (!media || !Number.isSafeInteger(media.tmdbId) || media.tmdbId <= 0) {
      result = { facts: [], health: [{ source: this.id, status: "degraded" }] };
    } else {
      const fingerprint = createHash("sha256").update(JSON.stringify([config.endpoint, config.secret, config.secondarySecret, config.useProxy])).digest("hex");
      const key = JSON.stringify([input.workflowRunId, media, fingerprint]);
      const previous = this.cache.get(key);
      if (input.workflowRunId && previous && previous.until > Date.now()) result = await previous.value;
      else {
        const value = (this.id === "re0" ? this.re0(config, media) : this.nullbr(config, media)).catch((): Result => ({
          facts: [], health: [{ source: this.id, status: "unreachable" }],
        }));
        if (input.workflowRunId) {
          if (this.cache.size >= 32) this.cache.clear();
          this.cache.set(key, { until: Date.now() + 60_000, value });
        }
        result = await value;
      }
    }
    const seen = new Set<string>();
    const facts = result.facts.filter(f => { if (seen.has(f.url)) return false; seen.add(f.url); return true; });
    const hash = createHash("sha256").update(JSON.stringify([this.id, input.keyword, input.workflowRunId ?? null, media ?? null, facts])).digest("hex").slice(0, 24);
    const snapshotId = input.workflowRunId ? input.workflowRunId + ":" + hash : this.id + "-" + hash;
    const candidates: ResourceCandidate[] = facts.map((f, index) => ({
      id: snapshotId + ":" + index, snapshotId, index, title: f.title, type: f.type, source: this.id,
      providerPayload: { url: f.url, password: f.password, datetime: f.datetime, rawType: f.type },
    }));
    return { id: snapshotId, provider: this.id, keyword: input.keyword, candidates, createdAt: new Date().toISOString(), sourceHealth: mergeSourceHealth(result.health) };
  }
  private async re0(config: ExternalServiceConfig, media: Media): Promise<Result> {
    let headers = { "X-API-Key": config.secret, Authorization: "Bearer " + config.secondarySecret, "Content-Type": "application/json" };
    const list=()=>this.read("re0", endpoint(config, "/api/open/resources/" + media.kind + "/" + media.tmdbId), { method: "GET", headers });
    let raw:unknown;
    try{raw=await list();}catch(e){
      if(!(e instanceof Error)||e.message!=="RESOURCE_UPSTREAM_HTTP_401")throw e;
      const refreshed=await resolveRe0ResourceConfig(true,config.secondarySecret);
      if(!refreshed||refreshed.endpoint!==config.endpoint||refreshed.secret!==config.secret)throw e;
      config=refreshed;
      headers={...headers,Authorization:"Bearer "+config.secondarySecret};
      raw=await list();
    }
    const body=record(raw);
    if (body["success"] !== true) throw Error("RE0_LIST_FAILED");
    const rows = array(body["data"]).map(record).filter(r => r["validate_status"] !== "invalid");
    const facts: Fact[] = [];
    let incomplete = false;
    const owned = rows.filter(r => {
      if (r["is_unlocked"] !== true) { incomplete = true; return false; }
      return true;
    });
    // Retrieval is limited to resources explicitly marked already owned by the
    // authenticated account. Never send an unlock request for a locked item:
    // the native OpenAPI has no verified atomic max-points guard.
    for (const row of owned.slice(0, 20)) {
      const slug = str(row["slug"]);
      if (!/^[A-Za-z0-9_-]{1,160}$/.test(slug)) { incomplete = true; continue; }
      try {
        const reply = record(await this.read("re0", endpoint(config, "/api/open/resources/unlock"), {
          method: "POST", headers, body: JSON.stringify({ slug }),
        }));
        if (reply["success"] !== true) { incomplete = true; continue; }
        const data = record(reply["data"]);
        const values = Array.isArray(data["items"]) ? data["items"].map(record).filter(v => v["slug"] === slug && v["success"] === true) : [data];
        for (const value of values) {
          const f = fact({ ...value, url: str(value["url"]) || str(value["full_url"]), title: row["title"], created_at: row["created_at"] }, this.allowed, "url", "title");
          if (f) facts.push(f);
        }
      } catch { incomplete = true; }
    }
    if (owned.length > 20) incomplete = true;
    return { facts, health: [{ source: "re0", status: incomplete ? "degraded" : "healthy" }] };
  }
  private async nullbr(config: ExternalServiceConfig, media: Media): Promise<Result> {
    const headers = { "X-APP-ID": config.secondarySecret!, "X-API-KEY": config.secret };
    const base = "/" + media.kind + "/" + media.tmdbId;
    const get = async (path: string) => record(await this.read("nullbr", endpoint(config, path), { method: "GET", headers }));
    const jobs: Array<{ source: string; run: () => Promise<{ facts: Fact[]; incomplete?: boolean }> }> = [];
    if (this.allowed.has("115")) jobs.push({ source: "nullbr-115", run: async () => {
      const facts: Fact[] = [];
      let incomplete = false;
      for (let page = 1; page <= 5; page++) {
        const data = await get(base + "/115?page=" + page);
        for (const row of array(data["115"])) { const f = fact(row, this.allowed, "share_link", "title"); if (f) facts.push(f); }
        const total = data["total_page"];
        if (typeof total !== "number" || !Number.isSafeInteger(total) || total <= page) break;
        if (page === 5) incomplete = true;
      }
      return { facts, incomplete };
    }});
    if (this.allowed.has("magnet")) {
      const paths = media.kind === "movie" ? [base + "/magnet"] : [...new Set(media.seasons ?? [])].filter(s => Number.isSafeInteger(s) && s >= 0).slice(0, 10).map(s => base + "/season/" + s + "/magnet");
      for (const path of paths) jobs.push({ source: "nullbr-magnet", run: async () => {
        const data = await get(path);
        const facts: Fact[] = [];
        for (const row of array(data["magnet"])) { const f = fact(row, this.allowed, "magnet", "name"); if (f) facts.push(f); }
        return { facts };
      }});
    }
    const facts: Fact[] = [], health: SourceHealth[] = [];
    // Sequential calls respect personal API quotas; the run cache prevents
    // repeated alias/quality keyword searches from consuming the same quota.
    for (const job of jobs) {
      try { const r = await job.run(); facts.push(...r.facts); health.push({ source: job.source, status: r.incomplete ? "degraded" : "healthy" }); }
      catch { health.push({ source: job.source, status: "unreachable" }); }
    }
    return { facts, health };
  }
}
export async function additionalResourceSources(allowedTypes: ResourceType[]): Promise<Array<{ name: string; provider: ResourceProvider }>> {
  const sources: Array<{ name: string; provider: ResourceProvider }> = [];
  for (const id of ["re0", "nullbr"] as const) {
    const config = await externalService(id);
    if (config?.enabled && config.secret && (id==="re0" || (config.secondarySecret&&allowedTypes.some(t => t === "115" || t === "magnet")))) {
      sources.push({ name: id, provider: new MetadataResourceProvider(id, allowedTypes) });
    }
  }
  const gying = await externalService("gying");
  if (gying?.enabled && gying.endpoint) {
    sources.push({ name: "gying", provider: new PanSouResourceProvider({
      baseURL: gying.endpoint, allowedTypes,
      fetchJson: async (url, init) => {
        const request = record(JSON.parse(init.body));
        const reply = await externalServiceFetch("gying", url, {
          method: init.method, headers: init.headers,
          body: JSON.stringify({ ...request, src: "plugin", plugins: ["gying"] }),
          signal: AbortSignal.timeout(init.timeoutMs ?? timeout),
        });
        if (!reply.ok) { await reply.body?.cancel().catch(() => undefined); throw Error("GYING_UPSTREAM_HTTP_" + reply.status); }
        return reply.json();
      },
    }) });
  }
  return sources;
}
