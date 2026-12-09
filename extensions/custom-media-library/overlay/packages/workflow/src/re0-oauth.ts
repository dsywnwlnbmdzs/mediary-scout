import { createHash, randomBytes } from "node:crypto";
import { externalService, externalServiceFetch, re0ApplicationReady, type ExternalServiceConfig, type Re0Profile } from "./external-services.js";
export const RE0_SCOPE="query unlock meta";
export const RE0_STATE_TTL=600_000;
export type Re0OAuthState={stateHash:string;accountId:string;fingerprint:string;expiresAt:number};
export type Re0Tokens={access:string;refresh?:string;expiresAt:number};
const record=(value:unknown):Record<string,unknown>=>value&&typeof value==="object"&&!Array.isArray(value)?value as Record<string,unknown>:{};
const sha=(v:string)=>createHash("sha256").update(v).digest("hex");
export function re0Fingerprint(cfg:ExternalServiceConfig):string{
  return sha(JSON.stringify([cfg.enabled,cfg.endpoint,cfg.secret,cfg.re0ClientId,cfg.re0RedirectUri,cfg.useProxy]));
}
export function createRe0Authorization(cfg:ExternalServiceConfig,accountId:string,now=Date.now()):{state:string;pending:Re0OAuthState;url:string}{
  if(!cfg.enabled||!re0ApplicationReady(cfg))throw Error("RE0_APPLICATION_REQUIRED");
  const state=randomBytes(32).toString("hex"),url=new URL(cfg.endpoint+"/openapi/authorize");
  url.searchParams.set("client_id",cfg.re0ClientId!);
  url.searchParams.set("redirect_uri",cfg.re0RedirectUri!);
  url.searchParams.set("scope",RE0_SCOPE);
  url.searchParams.set("state",state);
  return {state,url:url.href,pending:{stateHash:sha(state),accountId,fingerprint:re0Fingerprint(cfg),expiresAt:now+RE0_STATE_TTL}};
}
export function validRe0State(pending:unknown,state:string,cookie:string,accountId:string,cfg:ExternalServiceConfig,now=Date.now()):boolean{
  const p=record(pending);
  return cfg.enabled&&re0ApplicationReady(cfg)&&/^[a-f0-9]{64}$/.test(state)&&cookie===state&&p["stateHash"]===sha(state)&&p["accountId"]===accountId&&p["fingerprint"]===re0Fingerprint(cfg)&&typeof p["expiresAt"]==="number"&&p["expiresAt"]>now;
}
export function parseRe0Tokens(raw:unknown,now=Date.now()):Re0Tokens{
  const body=record(raw),data=record(body["data"]);
  const access=data["access_token"],refresh=data["refresh_token"],seconds=data["expires_in"];
  if(body["success"]!==true||typeof access!=="string"||!access.trim()||access.length>16384||typeof seconds!=="number"||!Number.isFinite(seconds)||seconds<=0||seconds>365*86400||(typeof data["token_type"]==="string"&&data["token_type"].toLowerCase()!=="bearer"))throw Error("RE0_TOKEN_RESPONSE_INVALID");
  return {access,expiresAt:now+seconds*1000,...(typeof refresh==="string"&&refresh.length>0&&refresh.length<=16384?{refresh}:{})};
}
export function re0WithTokens(cfg:ExternalServiceConfig,tokens:Re0Tokens,refreshing=false):ExternalServiceConfig{
  const {re0RefreshToken,re0ExpiresAt:_expiry,re0Profile,...rest}=cfg;
  const refresh=tokens.refresh||(refreshing?re0RefreshToken:undefined);
  return {...rest,secondarySecret:tokens.access,re0ExpiresAt:tokens.expiresAt,...(refresh?{re0RefreshToken:refresh}:{}),...(refreshing&&re0Profile?{re0Profile}:{})};
}
export function re0WithoutTokens(cfg:ExternalServiceConfig):ExternalServiceConfig{
  const {re0RefreshToken:_refresh,re0ExpiresAt:_expiry,re0Profile:_profile,...rest}=cfg;
  return {...rest,secondarySecret:""};
}
export function re0NeedsRefresh(cfg:ExternalServiceConfig,now=Date.now()):boolean{
  return Boolean(cfg.re0ExpiresAt&&cfg.re0ExpiresAt<=now+60000);
}
export async function requestRe0Tokens(cfg:ExternalServiceConfig,input:{code:string}|{refreshToken:string},fetchImpl:typeof fetch=globalThis.fetch):Promise<Re0Tokens>{
  if(!cfg.enabled||!re0ApplicationReady(cfg))throw Error("RE0_APPLICATION_REQUIRED");
  const refreshing="refreshToken" in input;
  const response=await externalServiceFetch("re0",cfg.endpoint+(refreshing?"/api/public/openapi/oauth/refresh":"/api/public/openapi/oauth/token"),{
    method:"POST",headers:{"X-API-Key":cfg.secret,"Content-Type":"application/json"},
    body:JSON.stringify(refreshing?{refresh_token:input.refreshToken}:{grant_type:"authorization_code",code:input.code,redirect_uri:cfg.re0RedirectUri}),
    signal:AbortSignal.timeout(15000),redirect:"error",cache:"no-store"
  },fetchImpl);
  if(!response.ok){await response.body?.cancel().catch(()=>undefined);throw Error("RE0_TOKEN_HTTP_"+response.status);}
  return parseRe0Tokens(await response.json());
}
export async function requestRe0Profile(cfg:ExternalServiceConfig,fetchImpl:typeof fetch=globalThis.fetch):Promise<Re0Profile>{
  if(!cfg.enabled||!cfg.secret||!cfg.secondarySecret)throw Error("RE0_AUTH_REQUIRED");
  const response=await externalServiceFetch("re0",cfg.endpoint+"/api/open/me",{method:"GET",headers:{"X-API-Key":cfg.secret,Authorization:"Bearer "+cfg.secondarySecret},signal:AbortSignal.timeout(15000),redirect:"error",cache:"no-store"},fetchImpl);
  if(!response.ok){await response.body?.cancel().catch(()=>undefined);throw Error("RE0_PROFILE_HTTP_"+response.status);}
  const body=record(await response.json()),data=record(body["data"]),meta=record(data["user_meta"]);
  if(body["success"]!==true||typeof data["id"]!=="number"||!Number.isFinite(data["id"]))throw Error("RE0_PROFILE_INVALID");
  const name=typeof data["nickname"]==="string"?data["nickname"]:typeof data["username"]==="string"?data["username"]:"影巢用户";
  const points=typeof data["points"]==="number"?data["points"]:meta["points"];
  return {nickname:name.slice(0,160),points:typeof points==="number"&&Number.isFinite(points)?points:null,checkedAt:Date.now()};
}
type Resolver=(force?:boolean,previousToken?:string)=>Promise<ExternalServiceConfig|undefined>;
const registry=globalThis as typeof globalThis&{__mediaryRe0TokenResolver?:Resolver};
export function installRe0TokenResolver(resolver:Resolver):void{registry.__mediaryRe0TokenResolver=resolver;}
export function uninstallRe0TokenResolverForTests():void{delete registry.__mediaryRe0TokenResolver;}
export async function resolveRe0ResourceConfig(force=false,previousToken?:string):Promise<ExternalServiceConfig|undefined>{
  const resolver=registry.__mediaryRe0TokenResolver;
  if(resolver)return resolver(force,previousToken);
  const cfg=await externalService("re0");
  return cfg?.enabled&&cfg.secondarySecret&&!force&&!re0NeedsRefresh(cfg)?cfg:undefined;
}
