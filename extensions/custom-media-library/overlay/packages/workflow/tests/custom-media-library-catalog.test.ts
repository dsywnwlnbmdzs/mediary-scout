import { describe, expect, it, vi } from "vitest";
import {
  DEFAULT_ACCOUNT_ID, DriveFileNotFoundError, InMemoryWorkflowRepository,
  encodeEmbyMediaSourceId, ensureVirtualEmbyToken, handleVirtualEmbyRequest,
  setVirtualEmbyEnabled, projectCustomMedia, withCustomMediaCatalog,
  type CustomLibrarySnapshot, type CustomMediaFile, type MediaTitle,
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
  const repository=withCustomMediaCatalog(native,{
    load:async(scope,nativeStates)=>projectCustomMedia({snapshots,storages:await native.listConnectedStorages(scope.accountId),
      accountId:scope.accountId,storageId:scope.connectedStorageId,nativeStates}),
    markMissing:missing,
  });
  await setVirtualEmbyEnabled(native,true);
  const token=await ensureVirtualEmbyToken(native,account),guest=await ensureVirtualEmbyToken(native,"guest");
  const req=(path:string,t=token,query:Record<string,string>={})=>({method:"GET",pathSegments:path.split("/").filter(Boolean),
    headers:new Headers({"X-Emby-Token":t}),query:new URLSearchParams(query)});
  return {native,repository,missing,req,guest,snapshots};
}
describe("Custom media Virtual Emby read adapter",()=>{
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
    const stream=await handleVirtualEmbyRequest(req("Videos/mov_42/stream",undefined,{MediaSourceId:encodeEmbyMediaSourceId("s115","f1")}),{repository,resolveDownloadLink:resolve});
    expect(stream.kind).toBe("redirect");expect(missing).toHaveBeenCalledTimes(1);
    expect((await native.listEpisodeCopies("native-season"))[0]?.fileIds).toEqual(["native-file"]);
    const pb=await handleVirtualEmbyRequest(req("Items/mov_42/PlaybackInfo"),{repository,resolveDownloadLink:resolve});
    if(pb.kind!=="json")throw Error("expected JSON");
    expect((pb.body as {MediaSources:{Id:string}[]}).MediaSources.some(v=>v.Id===encodeEmbyMediaSourceId("s115","f1"))).toBe(false);
  });
});
