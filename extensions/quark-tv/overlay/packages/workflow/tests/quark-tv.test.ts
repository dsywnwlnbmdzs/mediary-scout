import {describe,it,expect,vi} from "vitest";
import {QuarkTvClient,QuarkTvLogin,QUARK_TV_EXTSCREEN_ENDPOINT,withQuarkTvReads,parseQuarkTvCredential} from "../src/quark-tv-client.js";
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

describe("explicit TV OAuth login",()=>{
 const qr=Buffer.from([137,80,78,71,13,10,26,10,1,2,3]).toString("base64");
 it("creates a device, polls only Quark, then exchanges the confirmed code at the chosen relay",async()=>{
   let device="",polls=0;
   const fetcher=vi.fn(async(input:string|URL|Request,init?:RequestInit)=>{
     const url=new URL(String(input)),headers=new Headers(init?.headers);
     expect(headers.has("cookie")).toBe(false);
     expect(init?.redirect).toBe("error");
     if(url.origin==="https://open-api-drive.quark.cn"){
       expect(url.searchParams.get("access_token")).toBe("");
       if(url.pathname==="/oauth/authorize"){
         device=url.searchParams.get("device_id")!;
         expect(device).toMatch(/^[0-9a-f]{32}$/);
         return Response.json({status:0,qr_data:qr,query_token:"test-query"});
       }
       expect(url.pathname).toBe("/oauth/code");
       expect(url.searchParams.get("device_id")).toBe(device);
       expect(url.searchParams.get("query_token")).toBe("test-query");
       if(++polls===1)return Response.json({status:0});
       return Response.json({status:0,code:"authorized-code"});
     }
     expect(url.href).toBe(QUARK_TV_EXTSCREEN_ENDPOINT);
     const body=JSON.parse(String(init?.body));
     expect(body).toMatchObject({device_id:device,code:"authorized-code",platform:"tv"});
     expect(body).not.toHaveProperty("cookie");
     expect(body).not.toHaveProperty("query_token");
     return Response.json({code:200,data:{access_token:"new-access",refresh_token:"new-refresh"}});
   });
   const login=new QuarkTvLogin({tokenEndpoint:QUARK_TV_EXTSCREEN_ENDPOINT,allowLegacyHttp:true,fetch:fetcher});
   expect(await login.start()).toBe("data:image/png;base64,"+qr);
   expect(await login.poll()).toBeNull();
   expect(fetcher).toHaveBeenCalledTimes(2);
   expect(await login.poll()).toEqual({deviceId:device,accessToken:"new-access",refreshToken:"new-refresh"});
   expect(fetcher).toHaveBeenCalledTimes(4);
   await expect(login.poll()).rejects.toThrow("LOGIN_EXPIRED");
   expect(fetcher).toHaveBeenCalledTimes(4);
 });
 it("retains the QR session across the observed HTTP 400/11003 and transient failures before confirmation",async()=>{
   let polls=0,exchanges=0;
   const fetcher=vi.fn(async(input:string|URL|Request)=>{
     const url=new URL(String(input));
     if(url.pathname==="/oauth/authorize")return Response.json({status:0,qr_data:qr,query_token:"q"});
     if(url.pathname==="/oauth/code"){
       expect(url.searchParams.get("query_token")).toBe("q");
       ++polls;
       if(polls<=5)return Response.json({status:-1,errno:11003},{status:400});
       if(polls===6)return Response.json({status:-1},{status:503});
       if(polls===7)throw Error("temporary network failure");
       return Response.json({status:0,code:"confirmed-code"});
     }
     exchanges++;
     return Response.json({code:200,data:{access_token:"a",refresh_token:"r"}});
   });
   const login=new QuarkTvLogin({tokenEndpoint:"https://relay.example.com/token",fetch:fetcher});
   await login.start();
   for(let i=0;i<5;i++)expect(await login.poll()).toBeNull();
   await expect(login.poll()).rejects.toThrow("POLL_RETRY");
   await expect(login.poll()).rejects.toThrow("POLL_RETRY");
   expect(exchanges).toBe(0);
   expect(await login.poll()).toMatchObject({accessToken:"a",refreshToken:"r"});
   expect(exchanges).toBe(1);
 });
 it("does not treat other 400/401 responses as a pending scan",async()=>{
   for(const status of [400,401]){
     const fetcher=vi.fn(async(input:string|URL|Request)=>{
       const url=new URL(String(input));
       if(url.pathname==="/oauth/authorize")return Response.json({status:0,qr_data:qr,query_token:"q"});
       if(url.pathname==="/oauth/code")return Response.json({status:-1,errno:11004},{status});
       throw Error("unexpected relay request");
     });
     const login=new QuarkTvLogin({tokenEndpoint:"https://relay.example.com/token",fetch:fetcher});
     await login.start();
     await expect(login.poll()).rejects.toThrow("POLL_REJECTED");
     expect(fetcher).toHaveBeenCalledTimes(2);
   }
 });
 it("never accepts the pending-scan HTTP 400 for QR creation, token exchange or file reads",async()=>{
   const pending=()=>Response.json({status:-1,errno:11003},{status:400});
   const start=new QuarkTvLogin({tokenEndpoint:"https://relay.example.com/token",fetch:async()=>pending()});
   await expect(start.start()).rejects.toThrow("HTTP_400");
   const c=new QuarkTvClient({credential,fetch:async()=>pending()});
   await expect(c.list("0")).rejects.toThrow("HTTP_400");
   const exchange=new QuarkTvLogin({tokenEndpoint:"https://relay.example.com/token",fetch:async(input:string|URL|Request)=>{
     const url=new URL(String(input));
     if(url.pathname==="/oauth/authorize")return Response.json({status:0,qr_data:qr,query_token:"q"});
     if(url.pathname==="/oauth/code")return Response.json({status:0,code:"confirmed-code"});
     return pending();
   }});
   await exchange.start();
   await expect(exchange.poll()).rejects.toThrow("HTTP_400");
   await expect(exchange.poll()).rejects.toThrow("LOGIN_EXPIRED");
 });
 it("requires an explicit legacy HTTP opt-in and never allows another HTTP destination",()=>{
   expect(()=>new QuarkTvLogin({tokenEndpoint:QUARK_TV_EXTSCREEN_ENDPOINT})).toThrow("HTTPS");
   expect(()=>new QuarkTvLogin({tokenEndpoint:"http://other.example/token",allowLegacyHttp:true})).toThrow("HTTPS");
   expect(()=>new QuarkTvClient({credential,tokenEndpoint:"http://other.example/token",allowLegacyHttp:true})).toThrow("HTTPS");
   expect(()=>new QuarkTvClient({credential,tokenEndpoint:QUARK_TV_EXTSCREEN_ENDPOINT,allowLegacyHttp:true})).not.toThrow();
 });
 it("rejects unsafe QR payloads before exposing them",async()=>{
   const login=new QuarkTvLogin({tokenEndpoint:"https://relay.example.com/token",fetch:async()=>Response.json({status:0,qr_data:"data:image/svg+xml;base64,AAAA",query_token:"query"})});
   await expect(login.start()).rejects.toThrow("INVALID_QR");
 });
 it("checks cancellation again immediately before sending an authorization code",async()=>{
   const fetcher=vi.fn(async(input:string|URL|Request)=>{
     const u=new URL(String(input));
     if(u.pathname==="/oauth/authorize")return Response.json({status:0,qr_data:qr,query_token:"q"});
     if(u.pathname==="/oauth/code")return Response.json({status:0,code:"c"});
     throw Error("unexpected relay request");
   });
   const login=new QuarkTvLogin({tokenEndpoint:QUARK_TV_EXTSCREEN_ENDPOINT,allowLegacyHttp:true,fetch:fetcher});
   await login.start();
   await expect(login.poll(()=>{throw Error("CANCELLED");})).rejects.toThrow("CANCELLED");
   expect(fetcher).toHaveBeenCalledTimes(2);
 });
 it("checks revoked consent before renewing a stale executor",async()=>{
   const fetcher=vi.fn(async()=>Response.json({status:-1,errno:10001}));
   const c=new QuarkTvClient({credential,tokenEndpoint:QUARK_TV_EXTSCREEN_ENDPOINT,allowLegacyHttp:true,fetch:fetcher,beforeRefresh:async()=>{throw Error("CONSENT_REVOKED");},onRefresh:async()=>{}});
   await expect(c.list("0")).rejects.toThrow("CONSENT_REVOKED");
   expect(fetcher).toHaveBeenCalledTimes(1);
 });
 it("does not replay a failed or uncertain code exchange",async()=>{
   const fetcher=vi.fn(async(input:string|URL|Request)=>{
     const u=new URL(String(input));
     if(u.pathname==="/oauth/authorize")return Response.json({status:0,qr_data:qr,query_token:"q"});
     if(u.pathname==="/oauth/code")return Response.json({status:0,code:"c"});
     throw Error("connection lost");
   });
   const login=new QuarkTvLogin({tokenEndpoint:"https://relay.example.com/token",fetch:fetcher});
   await login.start();await expect(login.poll()).rejects.toThrow("REQUEST_FAILED");
   await expect(login.poll()).rejects.toThrow("LOGIN_EXPIRED");
   expect(fetcher).toHaveBeenCalledTimes(3);
 });
});
