import "server-only";
import pg from "pg";
import {createHash} from "node:crypto";
import {externalService,externalServiceFetch} from "@media-track/workflow";
import {postgresConnectionString} from "../workflow-runtime";

const MAX_CACHE=512*1024*1024,MAX_FILE=8*1024*1024;
const MAX_MEMORY_BYTES=32*1024*1024,MAX_MEMORY_ENTRIES=512,MEMORY_TTL=15*60*1000;
const DOWNLOAD_SLOTS=6,MAX_WAITERS=64;
const sizes=["w92","w154","w185","w342","w500","w780","w1280"] as const;
type Artwork={body:Buffer;mime:string;etag:string};
type State={pool:pg.Pool;ready?:Promise<void>;inflight:Map<string,Promise<Artwork|null>>;downloads:number;waiters:Array<()=>void>;memory:Map<string,{image:Artwork;expiresAt:number}>;memoryBytes:number};
const g=globalThis as typeof globalThis&{__mediaryArtworkCache?:State};
function state():State{
  return g.__mediaryArtworkCache??=( {pool:new pg.Pool({connectionString:postgresConnectionString(),max:3,connectionTimeoutMillis:5000}),inflight:new Map(),downloads:0,waiters:[],memory:new Map(),memoryBytes:0});
}
async function ready(s:State){
  s.ready??=s.pool.query("CREATE TABLE IF NOT EXISTS custom_media_artwork_cache (cache_key text PRIMARY KEY,body bytea NOT NULL,mime text NOT NULL,etag text NOT NULL,bytes integer NOT NULL,last_used timestamptz NOT NULL DEFAULT now())").then(()=>undefined).catch(e=>{delete s.ready;throw e;});
  await s.ready;
}
export function validArtworkPath(size:string,name:string):boolean{
  return (sizes as readonly string[]).includes(size)&&/^[A-Za-z0-9_-]{1,100}\.(?:jpe?g|png|webp)$/i.test(name);
}
export function selectArtworkSize(fallback:string,widthRaw:string|null,heightRaw:string|null):string{
  const w=Number(widthRaw),h=Number(heightRaw);
  const requested=Math.max(Number.isFinite(w)&&w>0?w:0,Number.isFinite(h)&&h>0?h/1.5:0);
  return requested?(sizes.find(x=>Number(x.slice(1))>=requested)??"w1280"):fallback;
}
function imageMime(body:Buffer):string|null{
  if(body.length<12)return null;
  if(body[0]===255&&body[1]===216&&body[2]===255)return "image/jpeg";
  if(body.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10])))return "image/png";
  if(body.toString("ascii",0,4)==="RIFF"&&body.toString("ascii",8,12)==="WEBP")return "image/webp";
  return null;
}
async function cached(s:State,key:string):Promise<Artwork|null>{
  const r=await s.pool.query<Artwork&{last_used:Date}>("SELECT body,mime,etag,last_used FROM custom_media_artwork_cache WHERE cache_key=$1",[key]);
  const row=r.rows[0];
  if(!row)return null;
  if(Date.now()-new Date(row.last_used).getTime()>6*3600*1000)
    await s.pool.query("UPDATE custom_media_artwork_cache SET last_used=now() WHERE cache_key=$1",[key]);
  return row;
}
function memoryHit(s:State,key:string):Artwork|null{
  const entry=s.memory.get(key);
  if(!entry)return null;
  s.memory.delete(key);
  if(entry.expiresAt<=Date.now()){s.memoryBytes-=entry.image.body.length;return null;}
  s.memory.set(key,entry);
  return entry.image;
}
function remember(s:State,key:string,image:Artwork){
  const existing=s.memory.get(key);
  if(existing){s.memoryBytes-=existing.image.body.length;s.memory.delete(key);}
  s.memory.set(key,{image,expiresAt:Date.now()+MEMORY_TTL});s.memoryBytes+=image.body.length;
  while(s.memoryBytes>MAX_MEMORY_BYTES||s.memory.size>MAX_MEMORY_ENTRIES){
    const oldest=s.memory.keys().next().value;
    if(oldest===undefined)break;
    s.memoryBytes-=s.memory.get(oldest)!.image.body.length;s.memory.delete(oldest);
  }
}
async function acquireSlot(s:State):Promise<boolean>{
  if(s.downloads<DOWNLOAD_SLOTS){s.downloads++;return true;}
  if(s.waiters.length>=MAX_WAITERS)return false;
  return new Promise(resolve=>{
    const resume=()=>{clearTimeout(timer);resolve(true);};
    const timer=setTimeout(()=>{const i=s.waiters.indexOf(resume);if(i>=0)s.waiters.splice(i,1);resolve(false);},20000);
    s.waiters.push(resume);
  });
}
function releaseSlot(s:State){const next=s.waiters.shift();if(next)next();else s.downloads--;}
async function download(s:State,size:string,name:string,key:string):Promise<Artwork|null>{
  if(!(await externalService("artwork"))?.enabled)return null;
  if(!await acquireSlot(s))return null;
  try{
    const cfg=await externalService("artwork");
    if(!cfg?.enabled)return null;
    const url=cfg.endpoint+"/"+size+"/"+encodeURIComponent(name);
    const res=await externalServiceFetch("artwork",url,{redirect:"error",signal:AbortSignal.timeout(10000),cache:"no-store"});
    const declared=Number(res.headers.get("content-length"));
    if(!res.ok||!res.body||(Number.isFinite(declared)&&declared>MAX_FILE)){
      await res.body?.cancel().catch(()=>undefined);return null;
    }
    const reader=res.body.getReader(),parts:Buffer[]=[];let bytes=0;
    try{for(;;){const chunk=await reader.read();if(chunk.done)break;bytes+=chunk.value.byteLength;if(bytes>MAX_FILE){await reader.cancel();return null;}parts.push(Buffer.from(chunk.value));}}
    finally{reader.releaseLock();}
    const body=Buffer.concat(parts,bytes),mime=imageMime(body);
    if(!mime)return null;
    const etag='"'+createHash("sha256").update(body).digest("hex")+'"';
    const client=await s.pool.connect();
    try{
      await client.query("BEGIN");
      // One bounded cache per instance, including multiple web workers.
      await client.query("SELECT pg_advisory_xact_lock(hashtext('mediary-artwork-cache'))");
      await client.query("INSERT INTO custom_media_artwork_cache(cache_key,body,mime,etag,bytes) VALUES($1,$2,$3,$4,$5) ON CONFLICT(cache_key) DO UPDATE SET body=EXCLUDED.body,mime=EXCLUDED.mime,etag=EXCLUDED.etag,bytes=EXCLUDED.bytes,last_used=now()",[key,body,mime,etag,bytes]);
      await client.query("WITH ordered AS (SELECT cache_key,sum(bytes) OVER (ORDER BY last_used DESC,cache_key) AS retained FROM custom_media_artwork_cache) DELETE FROM custom_media_artwork_cache WHERE cache_key IN (SELECT cache_key FROM ordered WHERE retained>$1)",[MAX_CACHE]);
      await client.query("COMMIT");
    }catch(error){await client.query("ROLLBACK").catch(()=>undefined);throw error;}finally{client.release();}
    return {body,mime,etag};
  }finally{releaseSlot(s);}
}
export async function readArtwork(size:string,name:string):Promise<Artwork|null>{
  if(!validArtworkPath(size,name)||!process.env.MEDIA_TRACK_POSTGRES_URL)return null;
  try{
    const s=state(),key=size+"/"+name;
    const hit=memoryHit(s,key);
    if(hit)return hit;
    const old=s.inflight.get(key);
    if(old)return old;
    if(s.inflight.size>=DOWNLOAD_SLOTS+MAX_WAITERS)return null;
    const task=(async()=>{
      await ready(s);
      const image=await cached(s,key)??await download(s,size,name,key);
      if(image)remember(s,key,image);
      return image;
    })().catch(()=>null).finally(()=>s.inflight.delete(key));
    s.inflight.set(key,task);
    return task;
  }catch{return null;}
}
export async function artworkResponse(request:Request,size:string,name:string,extraHeaders?:HeadersInit):Promise<Response>{
  const started=performance.now();
  const image=await readArtwork(size,name);
  const headers=new Headers(extraHeaders);
  headers.set("Server-Timing",`artwork;dur=${(performance.now()-started).toFixed(1)}`);
  if(!image){headers.set("Cache-Control","no-store");return new Response(null,{status:404,headers});}
  headers.set("Content-Type",image.mime);headers.set("ETag",image.etag);headers.set("Cache-Control","private, max-age=86400");
  headers.set("X-Content-Type-Options","nosniff");
  if(request.headers.get("if-none-match")===image.etag)return new Response(null,{status:304,headers});
  headers.set("Content-Length",String(image.body.length));
  return new Response(request.method==="HEAD"?null:new Uint8Array(image.body),{status:200,headers});
}
