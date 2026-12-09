import { describe, expect, it, vi } from "vitest";
import {
  DEFAULT_ACCOUNT_ID, DriveFileNotFoundError, InMemoryWorkflowRepository, VirtualEmbyCatalogCache,
  encodeEmbyMediaSourceId, ensureVirtualEmbyToken, handleVirtualEmbyRequest,
  setVirtualEmbyEnabled, projectCustomMedia, withCustomMediaCatalog,
  type CustomLibrarySnapshot, type CustomMediaFile, type MediaTitle,
  projectLocalMedia,localMediaId,type LocalMediaProgress,
} from "../src/index.js";
const account=DEFAULT_ACCOUNT_ID;
const title:MediaTitle={id:"tmdb_movie_42",tmdbId:42,type:"movie",title:"Example",originalTitle:"Example",year:2024,aliases:[],posterPath:"/example.jpg"};
const file=(id:string,dir:string,size:number):CustomMediaFile=>({fileId:id,directoryId:dir,path:"Example/"+id+".mkv",name:id+".mkv",sizeBytes:size,
  titleHint:"Example",yearHint:2024,tmdbIdHint:42,seasonNumber:1,episodeNumber:1,quality:"2160P"});
const snap=(storageId:string,files:CustomMediaFile[]):CustomLibrarySnapshot=>({
  root:{accountId:account,storageId,directoryId:"custom-"+storageId,mediaType:"movie",name:"我的媒体库/电影"},
  scannedAt:"2026-11-29T00:00:00Z",directories:3,files,
  resolutions:files.map(f=>({fileId:f.fileId,status:"matched",details:{title,seasons:[]}})),
});
async function fixture(){
  const native=new InMemoryWorkflowRepository();
  for(const id of [account,"guest"]){
    await native.createAccount({id,username:id,passwordHash:"",groupId:null,isOwner:id===account,createdAt:"2026-01-01T00:00:00Z"});
  }
  for(const [id,provider] of [["s115","pan115"],["sq","quark"]] as const){
    await native.upsertConnectedStorage({id,accountId:account,provider,providerUid:id,label:provider,payload:{},createdAt:"2026-01-01T00:00:00Z"});
  }
  await native.saveWorkflowRunSnapshot({
    accountId:account,connectedStorageId:"s115",title,
    season:{id:"native-season",mediaTitleId:title.id,seasonNumber:1,status:"completed",qualityPreference:"1080P",
      storageDirectoryId:"native-dir",totalEpisodes:1,latestAiredEpisode:1,latestAiredSource:"manual"},
    workflowRun:{id:"native-run",kind:"movie_init",status:"succeeded",trackedSeasonId:"native-season",
      startedAt:"2026-01-01T00:00:00Z",finishedAt:"2026-01-01T00:00:00Z",auditEvents:[]},
    episodes:[{trackedSeasonId:"native-season",episodeCode:"S01E01",airDate:null,title:"Example",airStatus:"aired",obtained:true,metadataStatus:"confirmed",verifiedFileIds:["native-file"]}],
    resourceSnapshots:[],decisions:[],transferAttempts:[],notifications:[],
  });
  await native.upsertEpisodeCopies([{trackedSeasonId:"native-season",episodeCode:"S01E01",storageId:"s115",
    fileIds:["native-file"],sizeBytes:1000,quality:"1080P",runId:"native-run",recordedAt:"2026-01-01T00:00:00Z"}]);
  const snapshots=[snap("s115",[file("f1","dir1",2000),file("f2","dir2",3000)]),snap("sq",[file("f3","dir3",4000)])];
  const missing=vi.fn(async(row:{file:CustomMediaFile})=>{
    for(const s of snapshots)s.missingFileIds=[...s.missingFileIds??[],row.file.fileId];
  });
  const progress=new Map<string,LocalMediaProgress>();
  const repository=withCustomMediaCatalog(native,{
    local:{load:async(accountId)=>projectLocalMedia({accountId,snapshots,storages:await native.listConnectedStorages(accountId),progress}),markMissing:missing,saveProgress:async(_accountId,id,value)=>{progress.set(id,value);}},
    load:async(scope,nativeStates,target)=>projectCustomMedia({snapshots,storages:await native.listConnectedStorages(scope.accountId),
      accountId:scope.accountId,storageId:scope.connectedStorageId,nativeStates,...(target?{target}:{})}),
    markMissing:missing,
  });
  await setVirtualEmbyEnabled(native,true);
  const token=await ensureVirtualEmbyToken(native,account),guest=await ensureVirtualEmbyToken(native,"guest");
  const req=(path:string,t=token,query:Record<string,string>={})=>({method:"GET",pathSegments:path.split("/").filter(Boolean),
    headers:new Headers({"X-Emby-Token":t}),query:new URLSearchParams(query)});
  return {native,repository,missing,req,guest,snapshots};
}
describe("Custom media Virtual Emby read adapter",()=>{
  it("filters the custom projection only after applying native title classification",async()=>{
    const {native,snapshots}=await fixture();
    const storages=await native.listConnectedStorages(account);
    const nativeStates=await native.listTrackedSeasonStates(account);
    const input={snapshots,storages,accountId:account,nativeStates};
    expect(projectCustomMedia({...input,target:{tmdbId:42,type:"movie"}}).files).toHaveLength(3);
    expect(projectCustomMedia({...input,target:{tmdbId:999,type:"movie"}}).files).toHaveLength(0);
    expect(projectCustomMedia({...input,target:{tmdbId:42,type:"tv"}}).files).toHaveLength(0);
  });
  it("merges native and independent copies, preserves individual versions, sizes and directory IDs",async()=>{
    const {native,repository,req}=await fixture();
    const dirs=vi.fn(async()=>[]);
    const pb=await handleVirtualEmbyRequest(req("Items/mov_42/PlaybackInfo"),{repository,resolveDownloadLink:vi.fn(),listDirectoryTree:dirs});
    expect(pb.kind).toBe("json");
    if(pb.kind!=="json")throw Error("expected JSON");
    const versions=(pb.body as {MediaSources:{Id:string;Size:number;Name:string}[]}).MediaSources;
    expect(versions.map(v=>v.Size).sort((a,b)=>a-b)).toEqual([1000,2000,3000,4000]);
    expect(versions.find(v=>v.Id===encodeEmbyMediaSourceId("s115","f1"))?.Name).toContain("自有媒体");
    expect((await native.listTrackedSeasonStates({accountId:account,connectedStorageId:null})).map(s=>s.season.id)).toEqual(["native-season"]);
    expect(dirs.mock.calls.length).toBeGreaterThan(0);
  });
  it("honors requested file for 302 and excludes Quark from remote playback",async()=>{
    const {repository,req}=await fixture();
    const resolve=vi.fn(async({fileId}:{fileId:string})=>({url:"https://example.com/"+fileId,headers:{},supportsRedirect:true}));
    const stream=await handleVirtualEmbyRequest(req("Videos/mov_42/stream",undefined,{MediaSourceId:encodeEmbyMediaSourceId("s115","f1")}),{
      repository,resolveDownloadLink:resolve,allowProxyStreams:false,
    });
    expect(stream).toMatchObject({kind:"redirect",status:302,location:"https://example.com/f1"});
    const pb=await handleVirtualEmbyRequest(req("Items/mov_42/PlaybackInfo"),{repository,resolveDownloadLink:resolve,allowProxyStreams:false});
    expect(pb.kind).toBe("json");
    if(pb.kind==="json")expect((pb.body as {MediaSources:unknown[]}).MediaSources).toHaveLength(3);
  });
  it("does not expose another account's custom files",async()=>{
    const {repository,req,guest}=await fixture();
    const res=await handleVirtualEmbyRequest(req("Items/mov_42/PlaybackInfo",guest),{repository,resolveDownloadLink:vi.fn()});
    expect(res).toMatchObject({kind:"json",status:404});
  });
  it("marks a missing custom file independently, fails over, and leaves native data intact",async()=>{
    const {repository,native,req,missing}=await fixture();
    const resolve=vi.fn(async({fileId}:{fileId:string})=>{
      if(fileId==="f1")throw new DriveFileNotFoundError("pan115",fileId);
      return {url:"https://example.com/"+fileId,headers:{},supportsRedirect:true};
    });
    const catalogCache=new VirtualEmbyCatalogCache({ttlMs:20_000});
    const ctx={repository,resolveDownloadLink:resolve,catalogCache};
    const warm=await handleVirtualEmbyRequest(req("Items/mov_42/PlaybackInfo"),ctx);
    if(warm.kind!=="json")throw Error("expected JSON");
    expect((warm.body as {MediaSources:{Id:string}[]}).MediaSources.some(v=>v.Id===encodeEmbyMediaSourceId("s115","f1"))).toBe(true);
    const stream=await handleVirtualEmbyRequest(req("Videos/mov_42/stream",undefined,{MediaSourceId:encodeEmbyMediaSourceId("s115","f1")}),ctx);
    expect(stream.kind).toBe("redirect");expect(missing).toHaveBeenCalledTimes(1);
    expect((await native.listEpisodeCopies("native-season"))[0]?.fileIds).toEqual(["native-file"]);
    const pb=await handleVirtualEmbyRequest(req("Items/mov_42/PlaybackInfo"),ctx);
    if(pb.kind!=="json")throw Error("expected JSON");
    expect((pb.body as {MediaSources:{Id:string}[]}).MediaSources.some(v=>v.Id===encodeEmbyMediaSourceId("s115","f1"))).toBe(false);
  });
});

describe("Independent unrecognized media",()=>{
  it("lists folders and plays pending files without assigning a TMDB ID or writing native rows",async()=>{
    const {repository,native,req,guest,snapshots}=await fixture();
    const a={...file("local115","dir1",5000),path:"春晚/2026/节目.4K.mkv",name:"节目.4K.mkv"};
    const b={...file("localq","dir2",6000),path:"Other/clip.mkv",name:"clip.mkv"};
    snapshots[0]!.files.push(a);
    snapshots[1]!.files.push(b);
    const id=localMediaId(account,"s115",a.fileId),qid=localMediaId(account,"sq",b.fileId);
    const resolve=vi.fn(async({fileId}:{fileId:string})=>({url:"https://example.com/"+fileId,headers:{},supportsRedirect:true}));
    const ctx={repository,resolveDownloadLink:resolve,catalogCache:new VirtualEmbyCatalogCache({ttlMs:20_000})};
    const res=await handleVirtualEmbyRequest(req("Items",undefined,{ParentId:"lib_other",Recursive:"true",IncludeItemTypes:"Video"}),ctx);
    if(res.kind!=="json")throw Error("expected JSON");
    const items=(res.body as {Items:{Id:string;ProviderIds:object}[]}).Items;
    expect(items.map(i=>i.Id).sort()).toEqual([id,qid].sort());
    expect(items.every(i=>Object.keys(i.ProviderIds).length===0)).toBe(true);
    const stream=await handleVirtualEmbyRequest(req("Videos/"+id+"/stream"),ctx);
    expect(stream).toMatchObject({kind:"redirect",status:302,location:"https://example.com/local115"});
    expect(await handleVirtualEmbyRequest(req("Videos/"+qid+"/stream"),{...ctx,allowProxyStreams:false})).toMatchObject({kind:"json",status:403});
    expect(await handleVirtualEmbyRequest(req("Items/"+id+"/PlaybackInfo",guest),ctx)).toMatchObject({kind:"json",status:404});
    const report=await handleVirtualEmbyRequest({...req("Sessions/Playing/Progress"),method:"POST",body:{ItemId:id,PositionTicks:120000000,RunTimeTicks:1000000000}},ctx);
    expect(report).toMatchObject({kind:"empty",status:204});
    const detail=await handleVirtualEmbyRequest(req("Items",undefined,{Ids:id}),ctx);
    if(detail.kind!=="json")throw Error("expected JSON");
    expect((detail.body as {Items:{UserData:object}[]}).Items[0]?.UserData).toMatchObject({PlaybackPositionTicks:120000000});
    expect((await native.listTrackedSeasonStates({accountId:account,connectedStorageId:null})).map(s=>s.season.id)).toEqual(["native-season"]);
  });
});


import {externalServiceDefault,installExternalServiceReader,uninstallExternalServiceReaderForTests,installExternalProxyTransport,uninstallExternalProxyTransportForTests} from "../src/external-services.js";
describe("Optional service proxy isolation from cloud playback",()=>{
  it("preserves exact 115 redirect and Quark LAN proxy even with an unavailable optional proxy",async()=>{
    const {repository,req,snapshots}=await fixture();
    const local={...file("local115","dir1",5000),path:"其他/clip.mkv",name:"clip.mkv"};
    snapshots[0]!.files.push(local);
    const readProxy=vi.fn(async()=>({endpoint:"http://127.0.0.1:1",username:"",password:""}));
    const transport=vi.fn(async()=>{throw Error("optional proxy unavailable");});
    const readPolicy=vi.fn(async(id:Parameters<typeof externalServiceDefault>[0])=>({...externalServiceDefault(id),enabled:true,useProxy:true}));
    installExternalServiceReader(readPolicy);
    installExternalProxyTransport(readProxy,transport);
    try{
      const url="https://media.example.test/file?token=opaque%2Bvalue%2F%3D";
      const link115={url,headers:{},supportsRedirect:true};
      const linkQuark={url:"https://quark.example.test/file",headers:{Cookie:"test-only",Referer:"https://pan.quark.cn/"},supportsRedirect:false};
      const resolve=vi.fn(async({fileId}:{fileId:string})=>fileId==="f3"?linkQuark:link115);
      const ctx={repository,resolveDownloadLink:resolve};
      for(const [item,source] of [["mov_42",encodeEmbyMediaSourceId("s115","native-file")],["mov_42",encodeEmbyMediaSourceId("s115","f1")],[localMediaId(account,"s115",local.fileId),encodeEmbyMediaSourceId("s115",local.fileId)]] as const){
        for(const allowProxyStreams of [false,true]){
          expect(await handleVirtualEmbyRequest(req("Videos/"+item+"/stream",undefined,{MediaSourceId:source}),{...ctx,allowProxyStreams})).toMatchObject({kind:"redirect",status:302,location:url,headers:{"Cache-Control":"no-store"}});
        }
      }
      expect(await handleVirtualEmbyRequest(req("Videos/mov_42/stream",undefined,{MediaSourceId:encodeEmbyMediaSourceId("sq","f3")}),{...ctx,allowProxyStreams:true})).toMatchObject({kind:"proxy",fileId:"f3",link:linkQuark});
      const remote=await handleVirtualEmbyRequest(req("Items/mov_42/PlaybackInfo"),{...ctx,allowProxyStreams:false});
      if(remote.kind!=="json")throw Error("expected JSON");
      expect((remote.body as {MediaSources:{Id:string}[]}).MediaSources.some(s=>s.Id===encodeEmbyMediaSourceId("sq","f3"))).toBe(false);
      expect(readPolicy).not.toHaveBeenCalled();
      expect(readProxy).not.toHaveBeenCalled();
      expect(transport).not.toHaveBeenCalled();
    }finally{
      uninstallExternalProxyTransportForTests();uninstallExternalServiceReaderForTests();
    }
  });
});
