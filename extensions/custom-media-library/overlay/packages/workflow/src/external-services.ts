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
  prowlarr:{label:"Prowlarr",endpoint:"",secretLabel:"API Key"},
  assrt:{label:"射手字幕",endpoint:"https://api.assrt.net/v1",secretLabel:"Token"},
  connect:{label:"Mediary Connect",endpoint:"https://mediaryconnect.app"},
  updates:{label:"GitHub 版本检查",endpoint:"https://api.github.com/repos/fancydirty/mediary-scout"},
  bark:{label:"Bark 通知",endpoint:"https://api.day.app",secretLabel:"设备 Key"},
  serverchan:{label:"Server 酱",endpoint:"https://sctapi.ftqq.com",secretLabel:"SendKey"},
  wecom:{label:"企业微信通知",endpoint:"https://qyapi.weixin.qq.com/cgi-bin/webhook/send",secretLabel:"Webhook Key"},
  webhook:{label:"自定义通知 Webhook",endpoint:""},
  mediaRefresh:{label:"外部媒体服务器刷新（使用原有配置）",endpoint:""},
} satisfies Record<string,{label:string;endpoint:string;secretLabel?:string;model?:string}>;
export type ExternalServiceId=keyof typeof EXTERNAL_SERVICE_DEFAULTS;
export interface ExternalServiceConfig {enabled:boolean;endpoint:string;secret:string;model:string}
export const EXTERNAL_SERVICE_IDS=Object.keys(EXTERNAL_SERVICE_DEFAULTS) as ExternalServiceId[];
export const externalServiceSetting=(id:ExternalServiceId)=>"external_service_"+id;
export function isExternalServiceId(id:unknown):id is ExternalServiceId{
  return typeof id==="string"&&Object.prototype.hasOwnProperty.call(EXTERNAL_SERVICE_DEFAULTS,id);
}
export function externalServiceDefault(id:ExternalServiceId):ExternalServiceConfig{
  const d: {endpoint:string;model?:string}=EXTERNAL_SERVICE_DEFAULTS[id];
  return {enabled:false,endpoint:d.endpoint,secret:"",model:d.model??""};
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
    return {enabled:v.enabled===true&&(id==="mediaRefresh"||Boolean(endpoint)),endpoint,secret:v.secret,model:v.model};
  }catch{return def;}
}
export function editExternalService(id:ExternalServiceId,prior:ExternalServiceConfig,input:{enabled:boolean;endpoint:string;secret:string;model:string;clearSecret?:boolean;reset?:boolean}):ExternalServiceConfig{
  if(input.reset)return externalServiceDefault(id);
  const endpoint=normalizeServiceEndpoint(input.endpoint);
  const model=input.model.trim();
  const key=input.secret.trim();
  if(key.length>16384||model.length>512)throw Error("配置值过长");
  if(input.enabled&&id!=="mediaRefresh"&&!endpoint)throw Error("启用前请填写 API 地址");
  // Changing URL never silently sends a previously saved credential to a new host.
  const secret=input.clearSecret?"":key||(endpoint===prior.endpoint?prior.secret:"");
  const definition: {label:string;endpoint:string;secretLabel?:string;model?:string}=EXTERNAL_SERVICE_DEFAULTS[id];
  if(input.enabled&&definition.secretLabel&&!secret&&id!=="llm")throw Error("启用前请填写凭据");
  if(input.enabled&&id==="llm"&&!model)throw Error("启用前请填写模型名称");
  return {enabled:input.enabled===true,endpoint,secret,model};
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
