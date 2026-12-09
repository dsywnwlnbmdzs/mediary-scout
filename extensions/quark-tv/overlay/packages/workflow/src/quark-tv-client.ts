// Independent Node adapter based on the documented Quark TV behavior and
// H2orange/quarkDav (MIT; see THIRD_PARTY_QUARK_TV_LICENSE).
// TV is read-only. Never send web cookies to this API or a token relay.
import { createHash,randomBytes } from "node:crypto";
import type { PackageTreeFile } from "./domain.js";
import type { DriveDownloadLink, StorageExecutor } from "./ports.js";
import { assertSafeExternalHttpUrl } from "./safe-external-url.js";

const BASE="https://open-api-drive.quark.cn";
export const QUARK_TV_EXTSCREEN_ENDPOINT="http://api.extscreen.com/quarkdrive/token";
const CLIENT_ID="d3194e61504e493eb6222857bccfed94";
const SIGN_KEY="kw2dvtd7p4t3pjl2d9ed9yc8yej8kw2d";
const DEVICE={app_ver:"1.8.2.2",device_brand:"Xiaomi",platform:"tv",device_name:"M2004J7AC",device_model:"M2004J7AC",build_device:"M2004J7AC",build_product:"M2004J7AC",device_gpu:"Adreno (TM) 550",activity_rect:"{}",channel:"GENERAL"};
const UA="Mozilla/5.0 (Linux; U; Android 13; zh-cn; M2004J7AC Build/UKQ1.231108.001) AppleWebKit/533.1 (KHTML, like Gecko) Mobile Safari/533.1";
const PAGE_SIZE=100,MAX_ENTRIES=40000;
const sleep=(ms:number)=>new Promise<void>(r=>setTimeout(r,ms));
type Json=Record<string,unknown>;
function record(v:unknown):Json{
  if(!v||typeof v!=="object"||Array.isArray(v))throw Error("QUARK_TV_INVALID_RESPONSE");
  return v as Json;
}
function token(v:unknown):string{
  if(typeof v!=="string"||v.length<1||v.length>8192||/[\s\x00-\x1f\x7f]/.test(v))throw Error("QUARK_TV_INVALID_CREDENTIAL");
  return v;
}
export interface QuarkTvCredential{deviceId:string;accessToken:string;refreshToken?:string}
export function parseQuarkTvCredential(raw:unknown):QuarkTvCredential{
  const v=record(raw),deviceId=token(v.deviceId??v.deviceID??v.device_id);
  if(!/^[A-Za-z0-9_-]{8,128}$/.test(deviceId))throw Error("QUARK_TV_INVALID_DEVICE");
  return {deviceId,accessToken:token(v.accessToken??v.access_token),...(v.refreshToken||v.refresh_token?{refreshToken:token(v.refreshToken??v.refresh_token)}:{})};
}
type TvListing={files:PackageTreeFile[];directories:Array<{id:string;name:string}>};
export interface QuarkTvOptions{
  credential:QuarkTvCredential;
  fetch?:typeof fetch;
  pause?:(ms:number)=>Promise<void>;
  /** No default: an administrator-configured HTTPS service or the exact
   * historical Extscreen HTTP service, only with explicit per-drive consent. */
  tokenEndpoint?:string;
  allowLegacyHttp?:boolean;
  beforeRefresh?:()=>Promise<void>;
  onRefresh?:(previous:QuarkTvCredential,next:QuarkTvCredential)=>Promise<void>;
}
function validateRelay(endpoint:string,allowLegacyHttp:boolean):string{
  const url=new URL(assertSafeExternalHttpUrl(endpoint,"QUARK_TV_TOKEN_ENDPOINT"));
  if(url.username||url.password||url.search||url.hash)throw Error("QUARK_TV_INVALID_TOKEN_ENDPOINT");
  if(url.protocol!=="https:"&&!(allowLegacyHttp&&url.toString()===QUARK_TV_EXTSCREEN_ENDPOINT))throw Error("QUARK_TV_TOKEN_ENDPOINT_REQUIRES_HTTPS");
  return url.toString();
}
function signRequest(deviceId:string,path:string,method="GET"){
  const time=String(Date.now());
  return {time,reqId:createHash("md5").update(deviceId+time).digest("hex"),
    signature:createHash("sha256").update(method+"&"+path+"&"+time+"&"+SIGN_KEY).digest("hex")};
}
async function readTvJson(fetcher:typeof fetch,url:string|URL,init:RequestInit,signal?:AbortSignal,allowPendingPoll=false):Promise<Json>{
  try{
    const timeout=AbortSignal.timeout(15000);
    const response=await fetcher(url,{...init,redirect:"error",cache:"no-store",signal:signal?AbortSignal.any([signal,timeout]):timeout});
    // The QR poll is the only endpoint allowed to interpret HTTP 400 as a
    // non-terminal state. A real unscanned session repeatedly returned
    // {status:-1,errno:11003} with HTTP 400. All other endpoints stay strict.
    if(!response.ok&&!(allowPendingPoll&&response.status===400))throw Error("QUARK_TV_HTTP_"+response.status);
    const reader=response.body?.getReader();
    if(!reader)throw Error("QUARK_TV_EMPTY_RESPONSE");
    const chunks:Buffer[]=[];let size=0;
    try{for(;;){const r=await reader.read();if(r.done)break;size+=r.value.byteLength;if(size>2*1024*1024){await reader.cancel();throw Error("QUARK_TV_RESPONSE_TOO_LARGE");}chunks.push(Buffer.from(r.value));}}
    finally{reader.releaseLock();}
    let data:Json;
    try{data=record(JSON.parse(Buffer.concat(chunks,size).toString("utf8")));}
    catch(error){if(!response.ok)throw Error("QUARK_TV_HTTP_"+response.status);throw error;}
    if(!response.ok&&!(data.status===-1&&data.errno===11003))throw Error("QUARK_TV_HTTP_"+response.status);
    return data;
  }catch(error){
    if(signal?.aborted)signal.throwIfAborted();
    if(error instanceof Error&&/^QUARK_TV_HTTP_\d{3}$/.test(error.message))throw error;
    throw Error("QUARK_TV_REQUEST_FAILED");
  }
}
async function exchangeTvToken(input:{fetcher:typeof fetch;endpoint:string;deviceId:string;authorization:{code:string}|{refresh_token:string};previousRefresh?:string}):Promise<QuarkTvCredential>{
  const {reqId}=signRequest(input.deviceId,"/token","POST");
  const response=await readTvJson(input.fetcher,input.endpoint,{method:"POST",headers:{"Content-Type":"application/json","User-Agent":UA},body:JSON.stringify({...DEVICE,device_id:input.deviceId,req_id:reqId,...input.authorization})});
  if(response.code!==200)throw Error("QUARK_TV_TOKEN_EXCHANGE_FAILED");
  const d=record(response.data);
  if(d.status===-1||Number(d.errno??0)!==0)throw Error("QUARK_TV_TOKEN_EXCHANGE_FAILED");
  const refresh=token(d.refresh_token??input.previousRefresh);
  return parseQuarkTvCredential({deviceId:input.deviceId,accessToken:d.access_token,refreshToken:refresh});
}
/** One device per authorization; the query token and authorization code stay
 * server-side. No third-party request before the user scans and confirms.
 * This is a private TV protocol, not an official public OAuth API. */
export class QuarkTvLogin{
  readonly deviceId=randomBytes(16).toString("hex");
  private readonly fetcher:typeof fetch;
  private readonly endpoint:string;
  private queryToken:string|null=null;
  private used=false;
  constructor(options:{tokenEndpoint:string;allowLegacyHttp?:boolean;fetch?:typeof fetch}){
    this.endpoint=validateRelay(options.tokenEndpoint,options.allowLegacyHttp===true);
    this.fetcher=options.fetch??globalThis.fetch;
  }
  private async auth(path:string,params:Record<string,string>){
    const {time,reqId,signature}=signRequest(this.deviceId,path);
    const url=new URL(BASE+path);
    url.search=new URLSearchParams({...DEVICE,device_id:this.deviceId,access_token:"",client_id:CLIENT_ID,scope:"netdisk",...params,req_id:reqId}).toString();
    return readTvJson(this.fetcher,url,{method:"GET",headers:{Accept:"application/json","User-Agent":UA,"x-pan-tm":time,"x-pan-token":signature,"x-pan-client-id":CLIENT_ID}},undefined,path==="/oauth/code");
  }
  async start():Promise<string>{
    if(this.queryToken||this.used)throw Error("QUARK_TV_LOGIN_ALREADY_STARTED");
    const response=await this.auth("/oauth/authorize",{auth_type:"code",qrcode:"1",qr_width:"460",qr_height:"460"});
    if(Number(response.status)>=400||Number(response.errno??0)!==0)throw Error("QUARK_TV_QR_FAILED");
    const data=typeof response.qr_data==="string"?response.qr_data.replace(/^data:image\/(?:png|jpeg);base64,/i,""):"";
    if(!data||data.length>700000||!(/^[A-Za-z0-9+/]+={0,2}$/).test(data))throw Error("QUARK_TV_INVALID_QR");
    const bytes=Buffer.from(data,"base64");
    const mime=bytes.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10]))?"png":bytes[0]===255&&bytes[1]===216&&bytes[2]===255?"jpeg":null;
    if(!mime)throw Error("QUARK_TV_INVALID_QR");
    this.queryToken=token(response.query_token);
    return "data:image/"+mime+";base64,"+bytes.toString("base64");
  }
  async poll(beforeExchange:()=>void=()=>{}):Promise<QuarkTvCredential|null>{
    if(!this.queryToken||this.used)throw Error("QUARK_TV_LOGIN_EXPIRED");
    let response:Json;
    try {
      response=await this.auth("/oauth/code",{query_token:this.queryToken});
    } catch (error) {
      // Retry transport errors and transient HTTP statuses only. Do not hide
      // other 4xx responses as if they were the observed pending-scan envelope.
      if(error instanceof Error&&/^(QUARK_TV_REQUEST_FAILED|QUARK_TV_HTTP_(408|429|5\d{2}))$/.test(error.message))throw Error("QUARK_TV_POLL_RETRY");
      throw Error("QUARK_TV_POLL_REJECTED");
    }
    if(response.status===-1&&response.errno===11003)return null;
    // The unauthenticated polling response may carry a non-zero provider
    // status until the scan is confirmed. Never exchange a numeric status code.
    if((response.status!==undefined&&![0,200].includes(Number(response.status)))||Number(response.errno??0)!==0||typeof response.code!=="string"||!response.code.trim())return null;
    const code=token(response.code);
    beforeExchange();
    this.used=true;this.queryToken=null; // do not replay an uncertain exchange
    return exchangeTvToken({fetcher:this.fetcher,endpoint:this.endpoint,deviceId:this.deviceId,authorization:{code}});
  }
}
export class QuarkTvClient{
  private credential:QuarkTvCredential;
  private readonly fetcher:typeof fetch;
  private readonly pause:(ms:number)=>Promise<void>;
  private readonly endpoint?:string;
  private pendingRefresh:Promise<void>|null=null;
  constructor(private readonly options:QuarkTvOptions){
    this.credential=parseQuarkTvCredential(options.credential);
    this.fetcher=options.fetch??globalThis.fetch;
    this.pause=options.pause??sleep;
    if(options.tokenEndpoint)this.endpoint=validateRelay(options.tokenEndpoint,options.allowLegacyHttp===true);
  }
  private fields(){return {...DEVICE,device_id:this.credential.deviceId};}
  private signed(path:string,method="GET"){return signRequest(this.credential.deviceId,path,method);}
  private async json(url:string|URL,init:RequestInit,signal?:AbortSignal):Promise<Json>{
    return readTvJson(this.fetcher,url,init,signal);
  }
  private async refresh():Promise<void>{
    if(!this.pendingRefresh){
      this.pendingRefresh=(async()=>{
        if(!this.endpoint||!this.credential.refreshToken||!this.options.onRefresh)throw Error("QUARK_TV_REAUTHORIZE_REQUIRED");
        const previous=this.credential;
        await this.options.beforeRefresh?.();
        const next=await exchangeTvToken({fetcher:this.fetcher,endpoint:this.endpoint,deviceId:previous.deviceId,authorization:{refresh_token:previous.refreshToken!},previousRefresh:previous.refreshToken!});
        await this.options.onRefresh(previous,next);
        this.credential=next;
      })().finally(()=>{this.pendingRefresh=null;});
    }
    return this.pendingRefresh;
  }
  private async request(path:string,params:Record<string,string>,signal?:AbortSignal,retry=true):Promise<Json>{
    const access=this.credential.accessToken,{time,reqId,signature}=this.signed(path);
    const url=new URL(BASE+path);
    url.search=new URLSearchParams({...this.fields(),...params,req_id:reqId,access_token:access}).toString();
    let data:Json;
    try{data=await this.json(url,{method:"GET",headers:{Accept:"application/json","User-Agent":UA,"x-pan-tm":time,"x-pan-token":signature,"x-pan-client-id":CLIENT_ID}},signal);}
    catch(e){
      if(retry&&e instanceof Error&&e.message==="QUARK_TV_HTTP_401"){
        if(this.credential.accessToken===access)await this.refresh();
        return this.request(path,params,signal,false);
      }
      throw e;
    }
    const code=Number(data.errno??0),status=Number(data.status);
    if((status===-1&&(code===10001||code===11001))||status===401){
      if(!retry)throw Error("QUARK_TV_REAUTHORIZE_REQUIRED");
      if(this.credential.accessToken===access)await this.refresh();
      return this.request(path,params,signal,false);
    }
    if(![0,200].includes(status)||code!==0)throw Error("QUARK_TV_API_REJECTED");
    return record(data.data);
  }
  async list(directoryId:string,signal?:AbortSignal):Promise<TvListing>{
    if(!directoryId||directoryId.length>512)throw Error("QUARK_TV_INVALID_DIRECTORY");
    const files:PackageTreeFile[]=[],directories:TvListing["directories"]=[],seen=new Set<string>();
    let expected:number|undefined;
    for(let page=0;page<=MAX_ENTRIES/PAGE_SIZE;page++){
      signal?.throwIfAborted();
      if(page)await this.pause(250);
      const data=await this.request("/file",{method:"list",parent_fid:directoryId,order_by:"1",desc:"0",category:"",source:"",ex_source:"",list_all:"0",page_size:String(PAGE_SIZE),page_index:String(page)},signal);
      const total=typeof data.total_count==="number"||typeof data.total_count==="string"&&data.total_count!==""?Number(data.total_count):NaN;
      if(!Number.isSafeInteger(total)||total<0||total>MAX_ENTRIES||expected!==undefined&&total!==expected||!Array.isArray(data.files)||data.files.length>PAGE_SIZE)throw Error("QUARK_TV_INCOMPLETE_LIST");
      expected=total;
      for(const raw of data.files){
        const item=record(raw),id=item.fid,name=item.filename,isDir=Number(item.isdir),size=Number(item.size??0);
        if(typeof id!=="string"||!id||seen.has(id)||typeof name!=="string"||!name||name==="."||name===".."||/[\/\\]/.test(name)||![0,1].includes(isDir)||!Number.isSafeInteger(size)||size<0)throw Error("QUARK_TV_INVALID_ENTRY");
        if(typeof item.pdir_fid==="string"&&item.pdir_fid!==directoryId)throw Error("QUARK_TV_DIRECTORY_CHANGED");
        seen.add(id);
        if(isDir===1)directories.push({id,name});else files.push({providerFileId:id,path:name,sizeBytes:size});
      }
      if(seen.size===total)return {files,directories};
      if(seen.size>total||data.files.length!==PAGE_SIZE)throw Error("QUARK_TV_INCOMPLETE_LIST");
    }
    throw Error("QUARK_TV_LIST_LIMIT");
  }
  async getDownloadUrl(fileId:string,signal?:AbortSignal):Promise<DriveDownloadLink>{
    if(!fileId||fileId.length>512)throw Error("QUARK_TV_INVALID_FILE");
    const d=await this.request("/file",{method:"download",group_by:"source",fid:fileId,resolution:"low,normal,high,super,2k,4k",support:"dolby_vision"},signal);
    if(typeof d.download_url!=="string"||!d.download_url)throw Error("QUARK_TV_NO_DOWNLOAD_URL");
    const url=assertSafeExternalHttpUrl(d.download_url,"QUARK_TV_DOWNLOAD");
    if(!url.startsWith("https://"))throw Error("QUARK_TV_INSECURE_DOWNLOAD");
    return {url,headers:{},supportsRedirect:true,ttlMs:60000};
  }
}
/** Read-side decorator. Acquisition continues to use its separately authorized
 * cookie executor. A configured TV failure never silently falls back to proxy. */
export function withQuarkTvReads(base:StorageExecutor,load:()=>Promise<QuarkTvClient|null>):StorageExecutor{
  let pending:Promise<QuarkTvClient|null>|null=null;
  const client=()=>pending??=load();
  async function tree(c:QuarkTvClient,root:string,depth:number){
    if(root==="0"||!root||!Number.isInteger(depth)||depth<1||depth>24)throw Error("QUARK_TV_UNSAFE_TREE");
    const files:PackageTreeFile[]=[],dirs:Array<{id:string;path:string}>=[],seen=new Set<string>();
    const stack=[{id:root,prefix:"",level:1}];
    while(stack.length){
      const n=stack.pop()!;
      if(seen.has(n.id)||seen.size>=10000)throw Error("QUARK_TV_TREE_LIMIT");
      seen.add(n.id);
      const listing=await c.list(n.id);
      for(const file of listing.files)files.push({...file,path:n.prefix+file.path});
      if(files.length>40000)throw Error("QUARK_TV_TREE_LIMIT");
      for(const child of listing.directories){
        const path=n.prefix+child.name;dirs.push({id:child.id,path});
        if(n.level<depth)stack.push({id:child.id,prefix:path+"/",level:n.level+1});
      }
    }
    return {files,dirs};
  }
  return new Proxy(base,{get(obj,key){
    if(key==="getDownloadUrl")return async(input:{fileId:string;userAgent?:string;signal?:AbortSignal})=>{
      const c=await client();if(c)return c.getDownloadUrl(input.fileId,input.signal);
      if(!obj.getDownloadUrl)throw Error("QUARK_DOWNLOAD_UNAVAILABLE");return obj.getDownloadUrl(input);
    };
    if(key==="listCustomMediaDirectory")return async(id:string)=>{
      const c=await client();if(c)return c.list(id);
      if(!obj.listCustomMediaDirectory)throw Error("QUARK_DIRECTORY_UNAVAILABLE");return obj.listCustomMediaDirectory(id);
    };
    if(key==="listChildDirectories")return async(id:string)=>{const c=await client();return c?(await c.list(id)).directories:obj.listChildDirectories(id);};
    if(key==="listTree")return async(input:{directoryId:string;maxDepth?:number})=>{const c=await client();return c?(await tree(c,input.directoryId,input.maxDepth??6)).files:obj.listTree(input);};
    if(key==="listSubdirectories")return async(input:{directoryId:string;maxDepth?:number})=>{const c=await client();return c?(await tree(c,input.directoryId,input.maxDepth??6)).dirs:obj.listSubdirectories(input);};
    const value=Reflect.get(obj,key,obj);
    return typeof value==="function"?value.bind(obj):value;
  }});
}
