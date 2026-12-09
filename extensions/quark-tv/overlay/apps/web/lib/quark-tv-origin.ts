import { resolveRequestOriginOrNull } from "./request-origin";

// Browser Fetch Metadata is protected from script modification. Reject sibling
// origins too (SameSite cookies alone do not protect same-site POST requests).
// The reverse proxy must overwrite forwarded host/proto with the public values.
export function isQuarkTvSameOrigin(headers: Headers): boolean {
  const site = headers.get("sec-fetch-site");
  if (site !== null && site !== "same-origin") return false;
  const origin = headers.get("origin");
  // This is a browser-only mutation endpoint. Do not accept opaque or missing
  // origins, and never compare against the container's internal NextURL.
  if (!origin || origin === "null") return false;
  const external = resolveRequestOriginOrNull(headers);
  if (!external) return false;
  try {
    const parsed = new URL(origin);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return false;
    if (parsed.origin !== origin) return false;
    return parsed.origin === new URL(external).origin;
  } catch {
    return false;
  }
}
