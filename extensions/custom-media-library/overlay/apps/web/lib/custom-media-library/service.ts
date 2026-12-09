import "server-only";
import pg from "pg";
import { randomUUID } from "node:crypto";
import {
  CustomMediaSnapshotStore, CustomMediaCheckpointStore, discoverCustomLibraryRoots, scanCustomLibrary, resolveCustomLibrarySnapshot, pendingCustomMediaSnapshot,
  createTmdbMetadataProvider, createTmdbSearchProvider, prepareMovieTarget,
  projectCustomMedia, emptyCustomMediaProjection, withCustomMediaCatalog, parseEmbyItemId,
  type CustomMediaReader, type CustomLibrarySnapshot, type CustomMetadataReader, type CustomMediaProjection,
  type TrackedSeasonState, type WorkflowRepository, type MediaType, type CustomMediaResolution,
  projectLocalMedia,type LocalMediaEntry,type LocalMediaProgress,
} from "@media-track/workflow";
import { isDemoMode } from "../demo-mode";
import { createCustomMovieFallback, prepareCustomSeriesTarget } from "./metadata";
import { whileInFlight } from "../update-hold";
import {
  createScanExecutorForStorage, getAccountScopedSettings, getWorkflowRepository, getTmdbAccesses,
  postgresConnectionString, isUpdateInProgress,
} from "../workflow-runtime";

type Job = {job_id:string;storage_id:string;status:string;stage:string;done:number;total:number;updated_at:Date};
type State = {pool:pg.Pool;store:CustomMediaSnapshotStore;ready?:Promise<void>};
const globalState=globalThis as typeof globalThis & {__customMediaLibraryState?:State};
function state():State {
  if(!globalState.__customMediaLibraryState) {
    const pool=new pg.Pool({connectionString:postgresConnectionString(),max:8,connectionTimeoutMillis:5000});
    globalState.__customMediaLibraryState={pool,store:new CustomMediaSnapshotStore(pool)};
  }
  return globalState.__customMediaLibraryState;
}
async function ready():Promise<State> {
  const s=state();
  s.ready??=(async()=>{
    await s.store.ensureSchema();
    await s.pool.query("CREATE TABLE IF NOT EXISTS custom_media_local_progress (account_id text NOT NULL,item_id text NOT NULL,progress jsonb NOT NULL,PRIMARY KEY(account_id,item_id))");
    await s.pool.query("CREATE TABLE IF NOT EXISTS custom_media_scan_jobs ("+
      "account_id text NOT NULL,storage_id text NOT NULL,job_id text NOT NULL,status text NOT NULL,"+
      "stage text NOT NULL,done integer NOT NULL,total integer NOT NULL,updated_at timestamptz NOT NULL,"+
      "PRIMARY KEY(account_id,storage_id))");
    await s.pool.query("CREATE TABLE IF NOT EXISTS custom_media_scan_config ("+
      "account_id text NOT NULL,storage_id text NOT NULL,enabled boolean NOT NULL DEFAULT false,"+
      "interval_minutes integer NOT NULL DEFAULT 60 CHECK(interval_minutes BETWEEN 15 AND 1440),"+
      "PRIMARY KEY(account_id,storage_id))");
  })().catch(error=>{delete s.ready;throw error;});
  await s.ready;
  return s;
}
function invalidateEmbyCatalog(accountId:string){
  (globalThis as typeof globalThis&{__mediaryCatalogCache?:{invalidate(id:string):void}}).__mediaryCatalogCache?.invalidate(accountId);
}
const supported=(provider:string)=>provider==="pan115" || provider==="quark";
function readonlyReader(executor:ReturnType<typeof createScanExecutorForStorage>):CustomMediaReader {
  const list=executor.listCustomMediaDirectory?.bind(executor);
  if(!list)throw Error("CUSTOM_MEDIA_COMPLETE_LIST_UNSUPPORTED");
  return {listChildDirectories:async id=>(await list(id)).directories,listTree:async input=>(await list(input.directoryId)).files,listCustomMediaDirectory:list,
    ...(executor.getDownloadUrl?{readSmallFile:async(file)=>{
      if(file.sizeBytes<=0||file.sizeBytes>262144||!/\.nfo$/i.test(file.path))return null;
      const link=await executor.getDownloadUrl!({fileId:file.providerFileId});
      const u=new URL(link.url);
      if(!["https:","http:"].includes(u.protocol)||u.username||u.password)return null;
      const res=await fetch(u,{headers:link.headers,redirect:"error",cache:"no-store",signal:AbortSignal.timeout(12000)});
      if(!res.ok||!res.body||Number(res.headers.get("content-length"))>262144){await res.body?.cancel().catch(()=>undefined);return null;}
      const reader=res.body.getReader(),chunks:Uint8Array[]=[];let n=0;
      try{for(;;){const part=await reader.read();if(part.done)break;n+=part.value.byteLength;if(n>262144){await reader.cancel();return null;}chunks.push(part.value);}}
      finally{reader.releaseLock();}
      return Buffer.concat(chunks).toString("utf8");
    }}:{})};

}
function summarize(s:CustomLibrarySnapshot) {
  const resolutions=s.resolutions??[];
  const missing=new Set(s.missingFileIds??[]);
  const matched=resolutions.filter(r=>r.status==="matched"&&!missing.has(r.fileId)).length;
  return {name:s.root.name,storageId:s.root.storageId,directoryId:s.root.directoryId,
    files:s.files.length,matched,pending:Math.max(0,s.files.length-matched-missing.size),scannedAt:s.scannedAt,emptyAwaitingConfirmation:Boolean(s.emptyObservedAt),resumed:Boolean(s.resumed)};
}
export interface CustomMediaDriveView {
  id:string;label:string;provider:string;active:boolean;
  job:{status:string;stage:string;done:number;total:number}|null;
  autoScan:boolean;intervalMinutes:number;
  libraries:Array<ReturnType<typeof summarize>>;
}
export async function getCustomMediaStatus(accountId:string):Promise<CustomMediaDriveView[]> {
  const s=await ready();
  const drives=(await getWorkflowRepository().listConnectedStorages(accountId)).filter(d=>supported(d.provider));
  const [snapshots,jobs,configs]=await Promise.all([
    s.store.list(accountId),
    s.pool.query<Job>("SELECT job_id,storage_id,status,stage,done,total,updated_at FROM custom_media_scan_jobs WHERE account_id=$1",[accountId]),
    s.pool.query<{storage_id:string;enabled:boolean;interval_minutes:number}>("SELECT storage_id,enabled,interval_minutes FROM custom_media_scan_config WHERE account_id=$1",[accountId]),
  ]);
  return drives.map(d=>{
    const job=jobs.rows.find(j=>j.storage_id===d.id);
    const config=configs.rows.find(c=>c.storage_id===d.id);
    return {id:d.id,label:d.provider==="pan115"?"115 网盘":"夸克网盘",provider:d.provider,active:d.status==="active",
      autoScan:config?.enabled??false,intervalMinutes:config?.interval_minutes??60,
      job:job?{status:job.status==="running" && Date.now()-new Date(job.updated_at).getTime()>120000?"interrupted":job.status,
        stage:job.stage,done:job.done,total:job.total}:null,
      libraries:snapshots.filter(snap=>snap.root.storageId===d.id).map(summarize)};
  });
}

export async function startCustomMediaScan(accountId:string,storageId:string,mode:"scan"|"rematch"="scan"):Promise<{ok:boolean;message:string}> {
  if(isUpdateInProgress()) return {ok:false,message:"正在更新，请稍后扫描。"};
  const repo=getWorkflowRepository();
  const drive=(await repo.listConnectedStorages(accountId)).find(d=>d.id===storageId && supported(d.provider) && d.status==="active");
  if(!drive) return {ok:false,message:"网盘未连接或已掉线。"};
  const s=await ready();
  const client=await s.pool.connect();
  const lockKey=JSON.stringify(["custom-media-scan",accountId,storageId]);
  let held=false;
  const jobId=randomUUID();
  const unlock=async()=>{
    try {if(held) await client.query("SELECT pg_advisory_unlock(hashtextextended($1,0))",[lockKey]);}
    catch {client.release(true);return;}
    client.release();
  };
  try {
    const locked=await client.query<{locked:boolean}>("SELECT pg_try_advisory_lock(hashtextextended($1,0)) AS locked",[lockKey]);
    held=locked.rows[0]?.locked===true;
    if(!held) {await unlock();return {ok:false,message:"该网盘已有扫描任务。"};}
    await client.query("INSERT INTO custom_media_scan_jobs(account_id,storage_id,job_id,status,stage,done,total,updated_at) "+
      "VALUES($1,$2,$3,'running','发现媒体目录',0,0,now()) ON CONFLICT(account_id,storage_id) DO UPDATE SET "+
      "job_id=EXCLUDED.job_id,status=EXCLUDED.status,stage=EXCLUDED.stage,done=0,total=0,updated_at=now()",
      [accountId,storageId,jobId]);
  } catch {await unlock();return {ok:false,message:"无法启动扫描任务。"};}
  const abort=new AbortController();
  const update=async(status:string,stage:string,done:number,total:number)=>{
    const result=await client.query("UPDATE custom_media_scan_jobs SET status=$4,stage=$5,done=$6,total=$7,updated_at=now() "+
      "WHERE account_id=$1 AND storage_id=$2 AND job_id=$3",[accountId,storageId,jobId,status,stage,done,total]);
    if(result.rowCount!==1) throw Error("CUSTOM_MEDIA_JOB_LOST");
  };
  const heartbeat=setInterval(()=>{
    void client.query("UPDATE custom_media_scan_jobs SET updated_at=now() WHERE account_id=$1 AND storage_id=$2 AND job_id=$3",
      [accountId,storageId,jobId]).then(r=>{if(r.rowCount!==1) abort.abort();}).catch(()=>abort.abort());
  },15000);
  heartbeat.unref();
  void whileInFlight(async()=>{
    try {
      if(isUpdateInProgress())throw Error("CUSTOM_MEDIA_UPDATE_HOLD");
      const accesses=await getTmdbAccesses(getAccountScopedSettings(accountId));
      const metadata=createTmdbMetadataProvider(accesses);
      const search=createTmdbSearchProvider(accesses,{tvDetailsLimit:0});
      const metadataReader:CustomMetadataReader={
        search:query=>search.searchMedia({query}),
        searchMovieFallback:createCustomMovieFallback(accesses),
        lookup:async(kind,tmdbId,includeSpecials)=>kind==="movie"
          ? {...await prepareMovieTarget({tmdbId,qualityPreference:"4K",metadataProvider:metadata}),seasons:[]}
          : prepareCustomSeriesTarget(tmdbId,metadata,includeSpecials),
      };
      if(mode==="rematch"){
        const snapshots=(await s.store.list(accountId)).filter(snap=>snap.root.storageId===storageId);
        let attempted=0,matched=0;
        for(const prior of snapshots){
          abort.signal.throwIfAborted();
          const pending=pendingCustomMediaSnapshot(prior);
          if(!pending.files.length)continue;
          await update("running","重新识别 "+prior.root.name,0,pending.files.length);
          const resolved=await resolveCustomLibrarySnapshot({snapshot:pending,reader:metadataReader,signal:abort.signal,
            onProgress:(done,total)=>update("running","重新识别 "+prior.root.name,done,total)});
          abort.signal.throwIfAborted();
          const current=(await repo.listConnectedStorages(accountId)).find(d=>d.id===storageId&&d.status==="active"&&d.providerUid===drive.providerUid);
          if(!current)throw Error("CUSTOM_MEDIA_STORAGE_CHANGED");
          if(!await s.store.refreshPending(resolved,client))throw Error("CUSTOM_MEDIA_INDEX_CHANGED");
          attempted+=pending.files.length;matched+=resolved.resolutions?.filter(r=>r.status==="matched").length??0;
        }
        invalidateEmbyCatalog(accountId);
        await update("completed","重新识别完成 · 新匹配 "+matched+" 个，仍待识别 "+(attempted-matched)+" 个",attempted,attempted);
        return;
      }
      const nativeDirectoryIds=[drive.rootCid,drive.moviesCid,drive.tvCid,drive.animeCid].filter((cid):cid is string=>Boolean(cid));
      const roots=await discoverCustomLibraryRoots({reader:readonlyReader(createScanExecutorForStorage(drive)),accountId,storageId,
        accountRootId:"0",nativeDirectoryIds});
      let awaitingEmpty=0;
      for(const root of roots) {
        abort.signal.throwIfAborted();
        await update("running","扫描 "+root.name,0,0);
        const checkpoint=new CustomMediaCheckpointStore(client,root);
        const snapshot=await scanCustomLibrary({reader:readonlyReader(createScanExecutorForStorage(drive)),root,nativeDirectoryIds,signal:abort.signal,
          checkpoint,bindingIdentity:drive.providerUid,
          onProgress:p=>update("running",(p.reusedDirectories?"继续扫描 ":"扫描 ")+root.name+" · "+p.files+" 个视频",p.doneDirectories,p.discoveredDirectories),
        });
        await update("running","识别 "+root.name,0,snapshot.files.length);
        const resolved=await resolveCustomLibrarySnapshot({snapshot,reader:metadataReader,prior:await s.store.get(root),signal:abort.signal,
          onProgress:(done,total)=>update("running","识别 "+root.name,done,total)});
        abort.signal.throwIfAborted();
        const current=(await repo.listConnectedStorages(accountId)).find(d=>d.id===storageId && d.status==="active" && d.providerUid===drive.providerUid);
        if(!current) throw Error("CUSTOM_MEDIA_STORAGE_CHANGED");
        // Publish the new category and retire an obsolete category ID atomically.
        // A failed scan never removes the old playable index.
        await client.query("BEGIN");
        try {
          const saved=await s.store.save(resolved,client);
          if(saved)await s.store.pruneSupersededRoot(root,client);
          await client.query("COMMIT");
          if(saved)invalidateEmbyCatalog(accountId);
        }catch(error){await client.query("ROLLBACK").catch(()=>undefined);throw error;}
        await checkpoint.clear();
        if(resolved.emptyObservedAt)awaitingEmpty++;
      }
      await update("completed",awaitingEmpty?"扫描完成 · "+awaitingEmpty+" 个分类空清单待复核，已保留旧索引":"扫描完成",3,3);
    } catch(error) {
      // No cloud URLs, credentials or upstream payloads in the client-facing status.
      const message=error instanceof Error?error.message:"";
      const stage=mode==="rematch"?"重新识别中断，已保留有效索引":message.startsWith("CUSTOM_MEDIA_DIRECTORY_NOT_UNIQUE")?"目录不存在或名称重复":message.startsWith("CUSTOM_MEDIA_SCAN_LIMIT")?"扫描达到安全上限，旧索引已保留":message.includes("ROOT_CHANGED_DURING_SCAN")?"扫描期间目录发生变化，请重新扫描":message.includes("INCOMPLETE_LIST")||message.includes("DUPLICATE")?"网盘清单不完整，已保护旧索引":"扫描中断，重试时优先恢复已完成的目录";
      await update("failed",stage,0,0).catch(()=>undefined);
    } finally {clearInterval(heartbeat);await unlock().catch(()=>undefined);}
  });
  return {ok:true,message:mode==="rematch"?"已开始重新识别待匹配文件，不重新扫盘。":"已开始只读扫描。"};
}

/** DB-only reads on normal web / playback requests; never scan cloud storage here. */
export async function getCustomMediaProjection(scope:{accountId:string;connectedStorageId:string|null},nativeStates:readonly TrackedSeasonState[],target?:{tmdbId:number;type:MediaType;seasonNumber?:number}):Promise<CustomMediaProjection> {
  if(isDemoMode()||!process.env.MEDIA_TRACK_POSTGRES_URL||!scope.accountId||scope.accountId==="acct_unauthenticated")return emptyCustomMediaProjection();
  try {
    const s=await ready();
    const [snapshots,storages]=await Promise.all([s.store.list(scope.accountId),getWorkflowRepository().listConnectedStorages(scope.accountId)]);
    return projectCustomMedia({snapshots,storages,accountId:scope.accountId,storageId:scope.connectedStorageId,nativeStates,...(target?{target}:{})});
  } catch {
    return emptyCustomMediaProjection();
  }
}

/** Only the Emby route may use this adapter. Public artwork matches the existing
 * upstream image contract, with no access to the user's indexed file paths. */
export function getCustomMediaEmbyRepository(native:WorkflowRepository,imageItemId?:string):WorkflowRepository {
  if(isDemoMode()||!process.env.MEDIA_TRACK_POSTGRES_URL)return native;
  return withCustomMediaCatalog(native,{
    load:getCustomMediaProjection,
    local:{load:accountId=>getOtherMedia(accountId),markMissing:async row=>{await (await ready()).store.markFileMissing(row.root,row.file.fileId);invalidateEmbyCatalog(row.root.accountId);},
      saveProgress:async(accountId,id,progress)=>{await (await ready()).pool.query("INSERT INTO custom_media_local_progress(account_id,item_id,progress) VALUES($1,$2,$3::jsonb) ON CONFLICT(account_id,item_id) DO UPDATE SET progress=EXCLUDED.progress",[accountId,id,JSON.stringify(progress)]);}},
    markMissing:async row=>{await (await ready()).store.markFileMissing(row.root,row.file.fileId);invalidateEmbyCatalog(row.root.accountId);},
    ...(imageItemId?{artwork:async()=>{
      const ref=parseEmbyItemId(imageItemId);
      if(!ref||ref.kind==="library")return null;
      const type=ref.kind==="movie"?"movie":ref.mediaType;
      const s=await ready();
      const nativeArtwork=await s.pool.query<{title:TrackedSeasonState["title"]}>("SELECT m.payload AS title FROM media_titles m WHERE m.payload->>'tmdbId'=$1 AND m.payload->>'type'=$2 AND (NULLIF(m.payload->>'posterPath','') IS NOT NULL OR NULLIF(m.payload->>'backdropPath','') IS NOT NULL) AND EXISTS (SELECT 1 FROM tracked_seasons t WHERE t.media_title_id=m.id) LIMIT 1",[String(ref.tmdbId),type]);
      const title=nativeArtwork.rows[0]?.title??await s.store.findArtwork(ref.tmdbId,type);
      if(!title)return null;
      return {accountId:"",connectedStorageId:null,title,
        season:{id:"custom-media:artwork",mediaTitleId:title.id,seasonNumber:1,status:"completed" as const,
          qualityPreference:"",storageDirectoryId:"",totalEpisodes:1,latestAiredEpisode:1,latestAiredSource:"metadata" as const},episodes:[]};
    }}:{}),
  });
}

export async function setCustomMediaSchedule(accountId:string,storageId:string,enabled:boolean,intervalMinutes:number):Promise<void> {
  if(!Number.isSafeInteger(intervalMinutes)||intervalMinutes<15||intervalMinutes>1440)throw Error("CUSTOM_MEDIA_INVALID_INTERVAL");
  const drive=(await getWorkflowRepository().listConnectedStorages(accountId)).find(d=>d.id===storageId&&supported(d.provider));
  if(!drive)throw Error("CUSTOM_MEDIA_STORAGE_NOT_FOUND");
  await (await ready()).pool.query("INSERT INTO custom_media_scan_config(account_id,storage_id,enabled,interval_minutes) "+
    "VALUES($1,$2,$3,$4) ON CONFLICT(account_id,storage_id) DO UPDATE SET enabled=EXCLUDED.enabled,interval_minutes=EXCLUDED.interval_minutes",
    [accountId,storageId,enabled,intervalMinutes]);
}

/** Runs only on the self-hosted Node server. DB is the source of truth and
 * per-drive advisory locks fence manual vs scheduled jobs. Limit automatic
 * work to one active scan at a time on small hosts. */
let schedulerBusy=false;
async function scanDueCustomMedia():Promise<void> {
  if(schedulerBusy||isUpdateInProgress())return;
  schedulerBusy=true;
  try {
    const s=await ready();
    const due=await s.pool.query<{account_id:string;storage_id:string}>(
      "SELECT c.account_id,c.storage_id FROM custom_media_scan_config c "+
      "JOIN connected_storages d ON d.id=c.storage_id AND d.account_id=c.account_id AND d.status='active' AND d.provider IN ('pan115','quark') "+
      "LEFT JOIN custom_media_scan_jobs j ON j.account_id=c.account_id AND j.storage_id=c.storage_id "+
      "WHERE c.enabled AND (j.updated_at IS NULL OR (j.status<>'running' AND j.updated_at <= now()-make_interval(mins=>c.interval_minutes)) "+
      "OR (j.status='running' AND j.updated_at < now()-interval '2 minutes')) "+
      "AND NOT EXISTS (SELECT 1 FROM custom_media_scan_jobs r WHERE r.status='running' AND r.updated_at >= now()-interval '2 minutes') "+
      "ORDER BY j.updated_at ASC NULLS FIRST LIMIT 1",
    );
    const row=due.rows[0];
    if(row)await startCustomMediaScan(row.account_id,row.storage_id);
  }catch {
    // Preserve old catalog; next scheduled tick retries.
  }finally{schedulerBusy=false;}
}
const schedulerGlobal=globalThis as typeof globalThis & {__customMediaSchedulerStarted?:boolean};
export function startCustomMediaScheduler():void {
  if(isDemoMode()||!process.env.MEDIA_TRACK_POSTGRES_URL||schedulerGlobal.__customMediaSchedulerStarted)return;
  schedulerGlobal.__customMediaSchedulerStarted=true;
  const timer=setInterval(()=>void scanDueCustomMedia(),60000);
  timer.unref();
}

export type CustomReviewFilter="pending"|"matched"|"all";
export interface CustomReviewRow {
  directoryId:string;fileId:string;path:string;titleHint:string;mediaType:MediaType;
  status:"matched"|"pending"|"missing";reason:string|null;tmdbId:number|null;matchedTitle:string|null;
  seasonNumber:number|null;episodeNumber:number|null;source:"manual"|"auto"|"nfo"|null;
}
export interface CustomReviewPage {items:CustomReviewRow[];total:number;page:number;pageSize:number}
export async function getCustomMediaReview(accountId:string,storageId:string,filter:CustomReviewFilter,page:number,query:string):Promise<CustomReviewPage> {
  const drive=(await getWorkflowRepository().listConnectedStorages(accountId)).find(d=>d.id===storageId&&supported(d.provider));
  if(!drive)throw Error("CUSTOM_MEDIA_STORAGE_NOT_FOUND");
  const snapshots=(await (await ready()).store.list(accountId)).filter(s=>s.root.storageId===storageId);
  const rows:CustomReviewRow[]=[];
  for(const snapshot of snapshots) {
    const missing=new Set(snapshot.missingFileIds??[]);
    const resolutions=new Map((snapshot.resolutions??[]).map(r=>[r.fileId,r]));
    for(const file of snapshot.files) {
      const resolution=resolutions.get(file.fileId);
      const match=resolution?.status==="matched"?resolution:null;
      const status=missing.has(file.fileId)?"missing":match?"matched":"pending";
      const row:CustomReviewRow={directoryId:snapshot.root.directoryId,fileId:file.fileId,path:file.path,titleHint:file.titleHint,
        mediaType:snapshot.root.mediaType,status,reason:resolution?.status==="pending"?resolution.reason:null,
        tmdbId:match?.details.title.tmdbId??file.tmdbIdHint,matchedTitle:match?.details.title.title??null,
        seasonNumber:match?.seasonNumber??file.seasonNumber,episodeNumber:match?.episodeNumber??file.episodeNumber,
        source:match?.source??(match?"auto":null)};
      if(filter!=="all"&&filter!==status)continue;
      const needle=query.toLowerCase().trim();
      if(needle&&!([row.path,row.titleHint,row.matchedTitle??"",String(row.tmdbId??"")].some(x=>x.toLowerCase().includes(needle))))continue;
      rows.push(row);
    }
  }
  rows.sort((a,b)=>a.path.localeCompare(b.path));
  const pageSize=30,safePage=Math.max(0,Math.min(page,Math.max(0,Math.ceil(rows.length/pageSize)-1)));
  return {items:rows.slice(safePage*pageSize,(safePage+1)*pageSize),total:rows.length,page:safePage,pageSize};
}
export interface CustomReviewCandidate {tmdbId:number;title:string;originalTitle:string;year:number}
export async function searchCustomMediaMatches(accountId:string,type:MediaType,query:string):Promise<CustomReviewCandidate[]> {
  const accesses=await getTmdbAccesses(getAccountScopedSettings(accountId));
  const provider=createTmdbSearchProvider(accesses,{maxResults:12,tvDetailsLimit:0});
  const candidates=await provider.searchMedia({query});
  return candidates.filter(c=>c.mediaType===(type==="movie"?"movie":"tv")).map(c=>({tmdbId:c.tmdbId,title:c.title,originalTitle:c.originalTitle,year:c.year}));
}
export interface CustomManualMatchInput {storageId:string;directoryId:string;fileId:string;tmdbId:number;seasonNumber:number|null;episodeNumber:number|null}
export async function manuallyMatchCustomMedia(accountId:string,input:CustomManualMatchInput):Promise<{ok:boolean;message:string}> {
  return whileInFlight(async()=>{
    if(isUpdateInProgress())return {ok:false,message:"正在更新，请稍后操作。"};
    const repo=getWorkflowRepository();
    const drive=(await repo.listConnectedStorages(accountId)).find(d=>d.id===input.storageId&&supported(d.provider));
    if(!drive)return {ok:false,message:"未找到此网盘。"};
    const s=await ready();
    const client=await s.pool.connect();
    const key=JSON.stringify(["custom-media-scan",accountId,input.storageId]);
    let held=false;
    try {
      const result=await client.query<{locked:boolean}>("SELECT pg_try_advisory_lock(hashtextextended($1,0)) AS locked",[key]);
      held=result.rows[0]?.locked===true;
      if(!held)return {ok:false,message:"该网盘正在扫描，扫描结束后再修改。"};
      const root={accountId,storageId:input.storageId,directoryId:input.directoryId};
      const snapshot=await s.store.get(root);
      const file=snapshot?.files.find(f=>f.fileId===input.fileId);
      if(!snapshot||!file||snapshot.missingFileIds?.includes(input.fileId))return {ok:false,message:"此文件已不在当前索引中，请刷新列表。"};
      const metadata=createTmdbMetadataProvider(await getTmdbAccesses(getAccountScopedSettings(accountId)));
      const movie=snapshot.root.mediaType==="movie";
      const details=movie?{...await prepareMovieTarget({tmdbId:input.tmdbId,qualityPreference:"4K",metadataProvider:metadata}),seasons:[]}:
        await prepareCustomSeriesTarget(input.tmdbId,metadata,input.seasonNumber===0);
      if(details.title.tmdbId!==input.tmdbId||(details.title.type==="movie")!==movie)return {ok:false,message:"TMDB 影视类型或 ID 不匹配。"};
      const season=movie?1:input.seasonNumber,episode=movie?1:input.episodeNumber;
      if(season===null||episode===null||!Number.isSafeInteger(season)||!Number.isSafeInteger(episode)||season<0||episode<1||
        (!movie&&!details.seasons.some(s=>s.seasonNumber===season&&episode<=s.totalEpisodes)))return {ok:false,message:"请选择 TMDB 元数据中存在的季和集。"};
      const current=(await repo.listConnectedStorages(accountId)).find(d=>d.id===drive.id&&d.providerUid===drive.providerUid);
      if(!current)return {ok:false,message:"网盘绑定已改变，请重新扫描。"};
      const resolution:Extract<CustomMediaResolution,{status:"matched"}>={fileId:input.fileId,status:"matched",source:"manual",details,seasonNumber:season,episodeNumber:episode};
      const saved=await s.store.setManualResolution(root,resolution,client);
      if(saved)invalidateEmbyCatalog(accountId);
      return saved?{ok:true,message:"已匹配："+details.title.title}:{ok:false,message:"索引已变化，请刷新后重试。"};
    } catch {
      return {ok:false,message:"无法验证 TMDB 影视信息或保存匹配，请检查元数据服务。"};
    }finally{
      let destroy=false;
      if(held)try{await client.query("SELECT pg_advisory_unlock(hashtextextended($1,0))",[key]);}catch{destroy=true;}
      client.release(destroy);
    }
  });
}

export async function getOtherMedia(accountId:string,storageId?:string|null):Promise<LocalMediaEntry[]>{
  if(isDemoMode()||!process.env.MEDIA_TRACK_POSTGRES_URL||!accountId||accountId==="acct_unauthenticated")return [];
  const s=await ready();
  const [snapshots,storages,progress]=await Promise.all([s.store.list(accountId),getWorkflowRepository().listConnectedStorages(accountId),
    s.pool.query<{item_id:string;progress:LocalMediaProgress}>("SELECT item_id,progress FROM custom_media_local_progress WHERE account_id=$1",[accountId])]);
  return projectLocalMedia({accountId,storageId,snapshots,storages,progress:new Map(progress.rows.map(r=>[r.item_id,r.progress]))});
}
