/**
 * Instance-level, explicit opt-in for optional outbound services. Never read
 * these flags from account_settings. Credentials belong to this exact endpoint.
 */
export const EXTERNAL_SERVICE_DEFAULTS = {
  tmdb:{label:"TMDB 官方元数据",endpoint:"https://api.themoviedb.org/3",secretLabel:"API Read Access Token"},
  tmdbProxy:{label:"TMDB 公共代理",endpoint:"https://tmdb-proxy.mediaryscout.app"},
  artwork:{label:"在线海报下载",endpoint:"https://image.tmdb.org/t/p"},
  pansou:{label:"PanSou 自建搜索",endpoint:"http://pansou"},
  pansouPublic:{label:"PanSou 公共搜索 / 备用",endpoint:"https://so.252035.xyz"},
  llm:{label:"AI 模型",endpoint:"https://api.kilo.ai/api/gateway",secretLabel:"API Key（可选）",model:"nvidia/nemotron-3-ultra-550b-a55b:free"},
  webSearch:{label:"AI 联网搜索（MCP）",endpoint:"https://search.parallel.ai/mcp"},
  jev:{label:"JEV 资源预筛",endpoint:"https://openrouter.ai/api/alpha/decisions",secretLabel:"API Key"},
  haisou:{label:"海搜",endpoint:"https://apiok.us/api/b9d1/search",secretLabel:"API Key"},
  re0:{label:"影巢（RE0 / HDHive）",endpoint:"https://hdhive.com",secretLabel:"OpenAPI 应用 Secret",secondarySecretLabel:"手动 Access Token（旧版兼容，可留空）"},
  nullbr:{label:"Nullbr",endpoint:"https://api.nullbr.com",secretLabel:"API Key",secondarySecretLabel:"App ID"},
  gying:{label:"观影（自建 PanSou gying 插件）",endpoint:""},
  prowlarr:{label:"Prowlarr",endpoint:"",secretLabel:"API Key"},
  assrt:{label:"射手字幕",endpoint:"https://api.assrt.net/v1",secretLabel:"Token"},
  connect:{label:"Mediary Connect",endpoint:"https://mediaryconnect.app"},
  updates:{label:"GitHub 版本检查",endpoint:"https://api.github.com/repos/fancydirty/mediary-scout"},
  bark:{label:"Bark 通知",endpoint:"https://api.day.app",secretLabel:"设备 Key"},
  serverchan:{label:"Server 酱",endpoint:"https://sctapi.ftqq.com",secretLabel:"SendKey"},
  wecom:{label:"企业微信通知",endpoint:"https://qyapi.weixin.qq.com/cgi-bin/webhook/send",secretLabel:"Webhook Key"},
  webhook:{label:"自定义通知 Webhook",endpoint:""},
  mediaRefresh:{label:"外部媒体服务器刷新（使用原有配置）",endpoint:""},
} satisfies Record<string,{label:string;endpoint:string;secretLabel?:string;secondarySecretLabel?:string;model?:string}>;
export type ExternalServiceId=keyof typeof EXTERNAL_SERVICE_DEFAULTS;
export type LlmProtocol="chat"|"responses";
export const LLM_REASONING_LEVELS=["default","none","low","medium","high","xhigh","max"] as const;
export type LlmReasoningEffort=typeof LLM_REASONING_LEVELS[number];
export interface ExternalServiceConfig {enabled:boolean;endpoint:string;secret:string;model:string;useProxy:boolean;secondarySecret?:string;re0ClientId?:string;re0RedirectUri?:string;re0RefreshToken?:string;re0ExpiresAt?:number;re0Profile?:Re0Profile;protocol?:LlmProtocol;reasoningEffort?:LlmReasoningEffort;storeResponses?:boolean}
export interface Re0Profile {nickname:string;points:number|null;checkedAt:number}
export function normalizeRe0RedirectUri(value:string):string {
  const raw=value.trim();
  if(!raw)return "";
  if(raw.length>2048)throw Error("无效影巢回调地址");
  let u:URL;
  try{u=new URL(raw);}catch{throw Error("无效影巢回调地址");}
  if((u.protocol!=="https:"&&!(u.protocol==="http:"&&["localhost","127.0.0.1","[::1]"].includes(u.hostname)))||u.username||u.password||u.search||u.hash||u.pathname!=="/api/re0/oauth/callback")throw Error("无效影巢回调地址");
  return u.href;
}
function re0Options(id:ExternalServiceId,raw:Record<string,unknown>):Partial<ExternalServiceConfig>{
  if(id!=="re0")return {};
  const re0ClientId=typeof raw.re0ClientId==="string"?raw.re0ClientId.trim():"";
  const re0RedirectUri=normalizeRe0RedirectUri(typeof raw.re0RedirectUri==="string"?raw.re0RedirectUri:"");
  const re0RefreshToken=typeof raw.re0RefreshToken==="string"?raw.re0RefreshToken.trim():"";
  if(re0ClientId.length>512||re0RefreshToken.length>16384)throw Error("配置值过长");
  const re0ExpiresAt=typeof raw.re0ExpiresAt==="number"&&Number.isFinite(raw.re0ExpiresAt)&&raw.re0ExpiresAt>0?raw.re0ExpiresAt:undefined;
  const p=raw.re0Profile as Partial<Re0Profile>|undefined;
  const re0Profile=p&&typeof p.nickname==="string"&&typeof p.checkedAt==="number"&&Number.isFinite(p.checkedAt)&&p.checkedAt>0?{nickname:p.nickname.slice(0,160),points:typeof p.points==="number"&&Number.isFinite(p.points)?p.points:null,checkedAt:p.checkedAt}:undefined;
  return {re0ClientId,re0RedirectUri,...(re0RefreshToken?{re0RefreshToken}:{}),...(re0ExpiresAt?{re0ExpiresAt}:{}),...(re0Profile?{re0Profile}:{})};
}
export function re0ApplicationReady(config:ExternalServiceConfig):boolean {
  try{return Boolean(config.secret&&config.re0ClientId&&config.re0RedirectUri&&new URL(config.endpoint).protocol==="https:"&&normalizeRe0RedirectUri(config.re0RedirectUri));}
  catch{return false;}
}
function llmOptions(id:ExternalServiceId,raw:{protocol?:unknown;reasoningEffort?:unknown;storeResponses?:unknown}):Pick<ExternalServiceConfig,"protocol"|"reasoningEffort"|"storeResponses">{
  if(id!=="llm")return {};
  return {protocol:raw.protocol==="responses"?"responses":"chat",reasoningEffort:LLM_REASONING_LEVELS.includes(raw.reasoningEffort as LlmReasoningEffort)?raw.reasoningEffort as LlmReasoningEffort:"default",storeResponses:raw.storeResponses===true};
}
export const EXTERNAL_SERVICE_IDS=Object.keys(EXTERNAL_SERVICE_DEFAULTS) as ExternalServiceId[];
export const externalServiceSetting=(id:ExternalServiceId)=>"external_service_"+id;
export function isExternalServiceId(id:unknown):id is ExternalServiceId{
  return typeof id==="string"&&Object.prototype.hasOwnProperty.call(EXTERNAL_SERVICE_DEFAULTS,id);
}
export function externalServiceDefault(id:ExternalServiceId):ExternalServiceConfig{
  const d: {endpoint:string;model?:string}=EXTERNAL_SERVICE_DEFAULTS[id];
  return {enabled:false,endpoint:d.endpoint,secret:"",model:d.model??"",useProxy:false,...(id==="re0"||id==="nullbr"?{secondarySecret:""}:{}),...llmOptions(id,{}),...re0Options(id,{})};
}
export function normalizeServiceEndpoint(value:string):string{
  const trimmed=value.trim();
  if(!trimmed)return "";
  if(trimmed.length>2048)throw Error("API 地址过长");
  const url=new URL(trimmed);
  if(!["https:","http:"].includes(url.protocol)||url.username||url.password||url.search||url.hash)
    throw Error("API 地址必须为 HTTP/HTTPS，不能包含凭据、查询参数或片段");
  return url.toString().replace(/\/+$/,"");
}
export function parseExternalService(id:ExternalServiceId,raw:string|null):ExternalServiceConfig{
  const def=externalServiceDefault(id);
  if(!raw)return def;
  try{
    const v=JSON.parse(raw) as Record<string,unknown>;
    if(!v||typeof v!=="object"||typeof v.endpoint!=="string"||typeof v.secret!=="string"||typeof v.model!=="string")return def;
    const endpoint=normalizeServiceEndpoint(v.endpoint);
    const definition:{label:string;endpoint:string;secretLabel?:string;secondarySecretLabel?:string;model?:string}=EXTERNAL_SERVICE_DEFAULTS[id];
    const secret=v.secret.trim(),model=v.model.trim(),options=llmOptions(id,v),oauth=re0Options(id,v);
    const secondarySecret=typeof v.secondarySecret==="string"?v.secondarySecret.trim():"";
    if(secret.length>16384||secondarySecret.length>16384||model.length>512)return def;
    const ready=(id==="mediaRefresh"||Boolean(endpoint))&&(!definition.secretLabel||id==="llm"||Boolean(secret))&&(!definition.secondarySecretLabel||Boolean(secondarySecret)||(id==="re0"&&re0ApplicationReady({...def,...oauth,endpoint,secret})))&&(id!=="llm"||Boolean(model))&&(id!=="re0"||new URL(endpoint).protocol==="https:");
    const validProtocol=id!=="llm"||v.protocol===undefined||v.protocol==="chat"||v.protocol==="responses";
    return {enabled:v.enabled===true&&ready&&validProtocol,endpoint,secret,model,useProxy:v.useProxy===true,...(definition.secondarySecretLabel?{secondarySecret}:{}),...options,...oauth};
  }catch{return def;}
}
export function editExternalService(id:ExternalServiceId,prior:ExternalServiceConfig,input:{enabled:boolean;endpoint:string;secret:string;model:string;useProxy?:boolean;protocol?:string;reasoningEffort?:string;storeResponses?:boolean;clearSecret?:boolean;secondarySecret?:string;clearSecondarySecret?:boolean;re0ClientId?:string;re0RedirectUri?:string;reset?:boolean}):ExternalServiceConfig{
  if(input.reset)return externalServiceDefault(id);
  const endpoint=normalizeServiceEndpoint(input.endpoint);
  const model=input.model.trim();
  const key=input.secret.trim();
  if(key.length>16384||model.length>512)throw Error("配置值过长");
  if(input.enabled&&id!=="mediaRefresh"&&!endpoint)throw Error("启用前请填写 API 地址");
  // Changing URL never silently sends a previously saved credential to a new host.
  const secret=input.clearSecret?"":key||(endpoint===prior.endpoint?prior.secret:"");
  const definition: {label:string;endpoint:string;secretLabel?:string;secondarySecretLabel?:string;model?:string}=EXTERNAL_SERVICE_DEFAULTS[id];
  const oauth=id==="re0"?re0Options(id,{re0ClientId:input.re0ClientId??prior.re0ClientId??"",re0RedirectUri:input.re0RedirectUri??prior.re0RedirectUri??""}):{};
  const sameApp=endpoint===prior.endpoint&&(id!=="re0"||(secret===prior.secret&&(oauth.re0ClientId??"")===(prior.re0ClientId??"")&&(oauth.re0RedirectUri??"")===(prior.re0RedirectUri??"")));
  const manual=(input.secondarySecret??"").trim();
  const secondarySecret=input.clearSecondarySecret?"":manual||(sameApp?prior.secondarySecret??"":"");
  if(id==="re0"&&sameApp&&!manual&&!input.clearSecondarySecret&&secondarySecret)Object.assign(oauth,re0Options(id,{...prior,...oauth}));
  if(id==="re0"&&input.enabled&&new URL(endpoint).protocol!=="https:")throw Error("影巢 API 必须使用 HTTPS");
  if(secondarySecret.length>16384)throw Error("配置值过长");
  if(input.enabled&&definition.secretLabel&&!secret&&id!=="llm")throw Error("启用前请填写凭据");
  if(input.enabled&&definition.secondarySecretLabel&&!secondarySecret&&!(id==="re0"&&re0ApplicationReady({...prior,...oauth,endpoint,secret})))throw Error("启用前请填写凭据");
  if(input.enabled&&id==="llm"&&!model)throw Error("启用前请填写模型名称");
  if(id==="llm"&&input.protocol!==undefined&&input.protocol!=="chat"&&input.protocol!=="responses")throw Error("无效 API 协议");
  if(id==="llm"&&input.reasoningEffort!==undefined&&!LLM_REASONING_LEVELS.includes(input.reasoningEffort as LlmReasoningEffort))throw Error("无效推理等级");
  const options=llmOptions(id,{protocol:input.protocol??prior.protocol,reasoningEffort:input.reasoningEffort??prior.reasoningEffort,storeResponses:input.storeResponses??prior.storeResponses});
  if(input.enabled&&id==="llm"&&options.protocol==="responses"&&!secret)throw Error("启用 Responses API 前请填写 API Key");
  return {enabled:input.enabled===true,endpoint,secret,model,useProxy:input.useProxy===true,...(definition.secondarySecretLabel?{secondarySecret}:{}),...options,...oauth};
}
type Reader=(id:ExternalServiceId)=>Promise<ExternalServiceConfig>;
const registry=globalThis as typeof globalThis & {__mediaryExternalServiceReader?:Reader};
export function installExternalServiceReader(reader:Reader):void{registry.__mediaryExternalServiceReader=reader;}
export function uninstallExternalServiceReaderForTests():void{delete registry.__mediaryExternalServiceReader;}
/** Library-only tests/CLI retain their existing explicitly supplied adapters.
 * The Next server installs the reader before any worker starts. Production
 * without the reader is fail-closed as well (including build prerender). */
export async function externalService(id:ExternalServiceId):Promise<ExternalServiceConfig|undefined>{
  const reader=registry.__mediaryExternalServiceReader;
  if(!reader)return process.env.NODE_ENV==="production"?externalServiceDefault(id):undefined;
  try{return await reader(id);}catch{return externalServiceDefault(id);}
}
export async function serviceAllowed(id:ExternalServiceId):Promise<boolean>{
  return (await externalService(id))?.enabled!==false;
}

/** A self-hosted web process is always policy-controlled, even during a
 * failed DB startup. Unit tests with injected ports remain independent. */
export function externalServicePolicyActive():boolean {
  return Boolean(registry.__mediaryExternalServiceReader)||process.env.NODE_ENV==="production";
}
export function serviceEndpointContains(base:string,target:string):boolean{
  try{const a=new URL(base),b=new URL(target),path=a.pathname.replace(/\/+$/,"");return a.origin===b.origin&&(b.pathname===path||b.pathname.startsWith(path+"/"));}
  catch{return false;}
}
export async function requireServiceEndpoint(ids:ExternalServiceId|readonly ExternalServiceId[],target:string):Promise<void>{
  if(!externalServicePolicyActive())return;
  const choices=typeof ids==="string"?[ids]:ids;
  for(const id of choices){const cfg=await externalService(id);if(cfg?.enabled&&serviceEndpointContains(cfg.endpoint,target))return;}
  throw Error("EXTERNAL_SERVICE_DISABLED");
}

/** Preserve the injected standalone adapter behavior, but never permit a
 * disabled service in the instrumented web process. */
export async function serviceRequestBase(id:ExternalServiceId,legacy:string):Promise<string>{
  const cfg=await externalService(id);
  if(!cfg)return legacy;
  if(!cfg.enabled||!cfg.endpoint)throw Error("EXTERNAL_SERVICE_DISABLED");
  return cfg.endpoint;
}


/** Optional instance proxy; never inferred from HTTP_PROXY or HTTPS_PROXY. */
export const EXTERNAL_PROXY_SETTING="external_service_proxy_v1";
export interface ExternalProxyConfig {endpoint:string;username:string;password:string}
export function externalProxyDefault():ExternalProxyConfig{return {endpoint:"",username:"",password:""};}
export function normalizeExternalProxyEndpoint(raw:string):string{
  if(!raw.trim())return "";
  const endpoint=normalizeServiceEndpoint(raw);
  const u=new URL(endpoint);
  if(u.pathname!=="/"||u.search||u.hash)throw Error("代理地址只能包含 HTTP/HTTPS 协议、主机和端口");
  return u.origin;
}
export function parseExternalProxy(raw:string|null):ExternalProxyConfig{
  try{
    const obj=raw?JSON.parse(raw):null;
    if(!obj||typeof obj.endpoint!=="string"||typeof obj.username!=="string"||typeof obj.password!=="string")return externalProxyDefault();
    const endpoint=normalizeExternalProxyEndpoint(obj.endpoint);
    if(!endpoint||obj.username.length>256||obj.username.includes(":")||obj.password.length>4096||(!obj.username&&obj.password))return externalProxyDefault();
    return {endpoint,username:obj.username,password:obj.password};
  }catch{return externalProxyDefault();}
}
export function editExternalProxy(prior:ExternalProxyConfig,input:{endpoint:string;username:string;password:string;clearPassword?:boolean;reset?:boolean}):ExternalProxyConfig{
  if(input.reset)return externalProxyDefault();
  const endpoint=normalizeExternalProxyEndpoint(input.endpoint);
  if(!endpoint)return externalProxyDefault();
  const username=input.username.trim();
  const password=input.clearPassword?"":input.password||(endpoint===prior.endpoint&&username===prior.username?prior.password:"");
  if(username.length>256||username.includes(":")||password.length>4096||(!username&&password))throw Error("无效代理认证配置");
  return {endpoint,username,password};
}
type ProxyReader=()=>Promise<ExternalProxyConfig>;
type ServiceTransport=(proxy:ExternalProxyConfig|null,input:Parameters<typeof fetch>[0],init:RequestInit,fetchImpl:typeof fetch)=>Promise<Response>;
const transports=globalThis as typeof globalThis&{__mediaryProxyReader?:ProxyReader;__mediaryServiceTransport?:ServiceTransport};
export function installExternalProxyTransport(reader:ProxyReader,transport:ServiceTransport):void{
  transports.__mediaryProxyReader=reader;transports.__mediaryServiceTransport=transport;
}
export function uninstallExternalProxyTransportForTests():void{
  delete transports.__mediaryProxyReader;delete transports.__mediaryServiceTransport;
}
/** Policy and transport are selected together, for each request. A failed
 * proxy never retries directly; disabling a service wins over proxy selection.
 * Media refresh has separately validated, administrator-configured targets. */
export async function externalServiceFetch(ids:ExternalServiceId|readonly ExternalServiceId[],input:Parameters<typeof fetch>[0],init?:RequestInit,fetchImpl:typeof fetch=globalThis.fetch):Promise<Response>{
  if(!externalServicePolicyActive())return fetchImpl(input,init);
  const target=typeof input==="string"?input:input instanceof URL?input.href:input.url;
  const u=new URL(target);
  if(!["http:","https:"].includes(u.protocol)||u.username||u.password)throw Error("EXTERNAL_SERVICE_INVALID_TARGET");
  const choices=typeof ids==="string"?[ids]:ids;
  const allowed:Array<{id:ExternalServiceId;config:ExternalServiceConfig}>=[];
  for(const id of choices){
    const config=await externalService(id);
    if(config?.enabled&&(id==="mediaRefresh"||serviceEndpointContains(config.endpoint,target)))allowed.push({id,config});
  }
  if(!allowed.length)throw Error("EXTERNAL_SERVICE_DISABLED");
  // A shared URL must not silently select the other service's proxy policy.
  allowed.sort((a,b)=>b.config.endpoint.length-a.config.endpoint.length);
  const selected=allowed[0]!;
  if(allowed.some(x=>x.config.endpoint.length===selected.config.endpoint.length&&x.config.useProxy!==selected.config.useProxy))throw Error("EXTERNAL_SERVICE_AMBIGUOUS_PROXY");
  const transport=transports.__mediaryServiceTransport;
  if(!transport)throw Error("EXTERNAL_SERVICE_TRANSPORT_UNAVAILABLE");
  let proxy:ExternalProxyConfig|null=null;
  if(selected.config.useProxy){
    proxy=await transports.__mediaryProxyReader?.()??null;
    if(!proxy?.endpoint)throw Error("EXTERNAL_PROXY_NOT_CONFIGURED");
  }
  return transport(proxy,input,{...init,redirect:"error",cache:"no-store"},fetchImpl);
}
