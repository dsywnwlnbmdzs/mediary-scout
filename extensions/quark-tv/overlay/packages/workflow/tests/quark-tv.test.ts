import {describe,it,expect,vi} from "vitest";
import {QuarkTvClient,withQuarkTvReads,parseQuarkTvCredential} from "../src/quark-tv-client.js";
import type {StorageExecutor} from "../src/ports.js";
const credential={deviceId:"synthetic-device-id",accessToken:"test-access",refreshToken:"test-refresh"};
const result=(data:unknown)=>Response.json({status:0,errno:0,data});
describe("Quark TV read driver",()=>{
 it("pages all entries including sidecars and does not transmit cookies",async()=>{
  const rows=Array.from({length:35000},(_,i)=>({fid:"f"+i,filename:"file"+i+(i%7===0?".mkv":".nfo"),isdir:0,size:100}));
  const fetcher=vi.fn(async(input:string|URL|Request,init?:RequestInit)=>{
   const u=new URL(String(input));expect(u.origin).toBe("https://open-api-drive.quark.cn");expect(new Headers(init?.headers).has("cookie")).toBe(false);
   expect(u.searchParams.get("access_token")).toBe("test-access");expect(u.searchParams.get("platform")).toBe("tv");
   const page=Number(u.searchParams.get("page_index"));
   return result({total_count:rows.length,files:rows.slice(page*100,(page+1)*100)});
  });
  const c=new QuarkTvClient({credential,fetch:fetcher,pause:async()=>{}});
  const list=await c.list("0");expect(list.files.length).toBe(35000);expect(list.files.filter(f=>f.path.endsWith(".mkv"))).toHaveLength(5000);
  expect(fetcher).toHaveBeenCalledTimes(350);
 });
 it("does not publish partial or duplicated inventory",async()=>{
  const c=new QuarkTvClient({credential,fetch:async()=>result({total_count:100,files:[{fid:"x",filename:"x.mkv",isdir:0,size:1}]}),pause:async()=>{}});
  await expect(c.list("0")).rejects.toThrow("INCOMPLETE_LIST");
  const dup=new QuarkTvClient({credential,fetch:async()=>result({total_count:2,files:[{fid:"x",filename:"x.mkv",isdir:0,size:1},{fid:"x",filename:"y.mkv",isdir:0,size:1}]}),pause:async()=>{}});
  await expect(dup.list("0")).rejects.toThrow("INVALID_ENTRY");
 });
 it("returns 302-ready links without web cookies and rejects insecure URLs",async()=>{
  const c=new QuarkTvClient({credential,fetch:async()=>result({download_url:"https://cdn.example.com/movie.mkv?signature=fake"})});
  expect(await c.getDownloadUrl("f1")).toMatchObject({headers:{},supportsRedirect:true});
  const bad=new QuarkTvClient({credential,fetch:async()=>result({download_url:"http://127.0.0.1/test"})});
  await expect(bad.getDownloadUrl("f1")).rejects.toThrow();
 });
 it("never sends refresh tokens to an unconfigured or HTTP relay",async()=>{
  const fetcher=vi.fn(async()=>Response.json({status:-1,errno:10001}));
  const c=new QuarkTvClient({credential,fetch:fetcher});
  await expect(c.list("0")).rejects.toThrow("REAUTHORIZE_REQUIRED");expect(fetcher).toHaveBeenCalledTimes(1);
  expect(()=>new QuarkTvClient({credential,tokenEndpoint:"http://relay.example/token"})).toThrow("HTTPS");
 });
 it("persists a rotated credential before retrying once",async()=>{
  const persist=vi.fn(async()=>{});
  const fetcher=vi.fn(async(input:string|URL|Request,init?:RequestInit)=>{
   const u=new URL(String(input));
   if(u.hostname==="relay.example.com"){expect(JSON.parse(String(init?.body)).refresh_token).toBe("test-refresh");return Response.json({code:200,data:{access_token:"new-access",refresh_token:"new-refresh"}});}
   if(u.searchParams.get("access_token")==="test-access")return Response.json({status:-1,errno:10001});
   return result({files:[],total_count:0});
  });
  const c=new QuarkTvClient({credential,fetch:fetcher,tokenEndpoint:"https://relay.example.com/token",onRefresh:persist});
  expect(await c.list("0")).toEqual({files:[],directories:[]});
  expect(persist).toHaveBeenCalledWith(credential,{deviceId:credential.deviceId,accessToken:"new-access",refreshToken:"new-refresh"});
  expect(fetcher).toHaveBeenCalledTimes(3);
 });
 it("does not downgrade a configured TV error to the cookie driver; writes unchanged",async()=>{
  const download=vi.fn(async()=>({url:"https://example.com",headers:{},supportsRedirect:false}));
  const create=vi.fn(async()=>"new-dir");
  const base={getDownloadUrl:download,createDirectory:create} as unknown as StorageExecutor;
  const c=new QuarkTvClient({credential,fetch:async()=>Response.json({status:-1,errno:10001})});
  const combined=withQuarkTvReads(base,async()=>c);
  await expect(combined.getDownloadUrl!({fileId:"1"})).rejects.toThrow("REAUTHORIZE_REQUIRED");
  expect(download).not.toHaveBeenCalled();
  expect(await combined.createDirectory({name:"x",parentId:"0"})).toBe("new-dir");
  expect(await withQuarkTvReads(base,async()=>null).getDownloadUrl!({fileId:"1"})).toMatchObject({supportsRedirect:false});
 });
 it("imports quarkDav-compatible authorized fields",()=>{
  expect(parseQuarkTvCredential({deviceID:"synthetic-device-id",accessToken:"test-access",refreshToken:"test-refresh"})).toEqual(credential);
 });
});
