import { describe, expect, it, vi } from "vitest";
import { discoverCustomLibraryRoots, scanCustomLibrary, parseCustomMediaFile } from "../src/custom-media-library/scanner.js";
import { matchCustomMediaFile } from "../src/custom-media-library/matcher.js";
import type { CustomLibraryRoot, CustomMediaReader } from "../src/custom-media-library/scanner.js";
const root: CustomLibraryRoot = { accountId: "a", storageId: "s", directoryId: "movies", mediaType: "movie", name: "我的媒体库/电影" };
const mk = (path: string, id: string, sizeBytes = 1000) => ({path, providerFileId:id, sizeBytes});
function reader(): CustomMediaReader {
  return {
    listChildDirectories: vi.fn(async id => ({
      "0": [{id:"native",name:"Mediary Scout"},{id:"custom",name:"我的媒体库"}],
      custom: [{id:"movies",name:"电影"},{id:"tv",name:"电视剧"},{id:"anime",name:"动漫"}],
      movies:[{id:"title",name:"Example (2024) {tmdb-42}"}],
      title: [],
    } as Record<string,{id:string;name:string}[]>)[id] ?? []),
    listTree: vi.fn(async ({directoryId,maxDepth}) => {
      expect(maxDepth).toBe(1);
      return directoryId === "title" ? [
        mk("Example.2160p.mkv","f1"), mk("Example.1080p.mp4","f2"),
        mk("sample.mkv","sample"), mk("movie.nfo","nfo"),
      ] : [];
    }),
  };
}
describe("custom media read-only discovery and scan", () => {
  it("finds exactly the three existing categories without creating anything", async () => {
    const r = reader();
    const roots = await discoverCustomLibraryRoots({reader:r,accountId:"a",storageId:"s",accountRootId:"0",nativeDirectoryIds:["native"]});
    expect(roots.map(d=>d.directoryId)).toEqual(["movies","tv","anime"]);
    expect(r.listChildDirectories).toHaveBeenCalledTimes(2);
  });
  it("preserves video versions and excludes NFO/sample files", async () => {
    const snap = await scanCustomLibrary({reader:reader(),root,nativeDirectoryIds:["native"]});
    expect(snap.directories).toBe(2);
    expect(snap.files.map(f=>f.fileId).sort()).toEqual(["f1","f2"]);
    expect(snap.files.every(f=>f.directoryId==="title" && f.tmdbIdHint===42 && f.yearHint===2024)).toBe(true);
    expect(snap.files.map(f=>f.quality).sort()).toEqual(["1080P","2160P"]);
  });
  it("fails closed if a selected root or descendant overlaps a native directory", async () => {
    const r = reader();
    await expect(scanCustomLibrary({reader:r,root,nativeDirectoryIds:["movies"]})).rejects.toThrow("NATIVE_DIRECTORY");
    expect(r.listTree).not.toHaveBeenCalled();
    await expect(scanCustomLibrary({reader:r,root,nativeDirectoryIds:["title"]})).rejects.toThrow("NATIVE_DIRECTORY");
  });
  it("never recursively scans the account root", async () => {
    const r = reader();
    await expect(scanCustomLibrary({reader:r,root:{...root,directoryId:"0"},nativeDirectoryIds:[]})).rejects.toThrow("UNSAFE_DIRECTORY");
    expect(r.listTree).not.toHaveBeenCalled();
  });
  it("rejects partial scans caused by limits and upstream errors", async () => {
    const r = reader();
    await expect(scanCustomLibrary({reader:r,root,nativeDirectoryIds:[],limits:{maxDirectories:1}})).rejects.toThrow("SCAN_LIMIT");
    await expect(scanCustomLibrary({reader:{...r,listTree:async()=>{throw new Error("network");}},root,nativeDirectoryIds:[]})).rejects.toThrow("network");
  });
  it("requires exact episode evidence and leaves unknown/multiple episodes pending", () => {
    const parse=(name:string,dirs=["Series (2024)","Season 02"])=>parseCustomMediaFile({mediaType:"tv",relativeDirectory:dirs,directoryId:"dir",file:mk(name,"f")})!;
    expect(parse("Series.S02E03.1080p.mkv")).toMatchObject({seasonNumber:2,episodeNumber:3});
    expect(parse("第3集.mkv")).toMatchObject({seasonNumber:2,episodeNumber:3});
    expect(parse("Series.S02E03-E04.mkv")).toMatchObject({seasonNumber:null,episodeNumber:null});
    expect(parse("Series.S02E03-04.mkv")).toMatchObject({seasonNumber:null,episodeNumber:null});
    expect(parse("Series.S02E03-1080p.mkv")).toMatchObject({seasonNumber:2,episodeNumber:3});
    expect(parse("Series.S01E03.mkv")).toMatchObject({seasonNumber:null,episodeNumber:null});
    expect(parse("03.mkv",["Series (2024)"])).toMatchObject({seasonNumber:null,episodeNumber:null});
  });
});
describe("conservative matching", () => {
  const file = parseCustomMediaFile({mediaType:"movie",relativeDirectory:["Example (2024)"],directoryId:"d",file:mk("Example.mkv","f")})!;
  const candidate = {tmdbId:42,mediaType:"movie" as const,title:"Example",year:2024};
  it("matches exact title, type and year only", () => {
    expect(matchCustomMediaFile(file,"movie",[candidate])).toMatchObject({status:"matched",tmdbId:42});
    expect(matchCustomMediaFile(file,"movie",[{...candidate,year:2023}])).toMatchObject({status:"pending",reason:"no_match"});
    expect(matchCustomMediaFile(file,"movie",[{...candidate,mediaType:"tv"}])).toMatchObject({status:"pending"});
    expect(matchCustomMediaFile(file,"movie",[candidate,{...candidate,tmdbId:43}])).toMatchObject({status:"pending",reason:"ambiguous"});
  });
  it("verifies explicit IDs against metadata", () => {
    expect(matchCustomMediaFile({...file,tmdbIdHint:42},"movie",[])).toMatchObject({status:"pending",reason:"unverified_id"});
    expect(matchCustomMediaFile({...file,tmdbIdHint:42},"movie",[candidate])).toMatchObject({status:"matched"});
  });
});

import { resolveCustomLibrarySnapshot, type CustomTitleDetails } from "../src/custom-media-library/resolve.js";
describe("metadata resolution", () => {
  const details:CustomTitleDetails={title:{id:"tmdb_movie_42",tmdbId:42,type:"movie",title:"Example",originalTitle:"Example",year:2024,aliases:[]},seasons:[]};
  it("retains all versions but fetches metadata once, and skips unchanged matches on next scan",async()=>{
    const snapshot=await scanCustomLibrary({reader:reader(),root,nativeDirectoryIds:[]});
    const metadata={lookup:vi.fn(async()=>details),search:vi.fn(async()=>[])};
    const resolved=await resolveCustomLibrarySnapshot({snapshot,reader:metadata});
    expect(resolved.resolutions?.map(r=>r.status)).toEqual(["matched","matched"]);
    expect(metadata.lookup).toHaveBeenCalledTimes(1);
    await resolveCustomLibrarySnapshot({snapshot,reader:metadata,prior:resolved});
    expect(metadata.lookup).toHaveBeenCalledTimes(1);
  });
  it("retains unknown metadata as pending rather than fabricating a title",async()=>{
    const snapshot=await scanCustomLibrary({reader:reader(),root,nativeDirectoryIds:[]});
    const result=await resolveCustomLibrarySnapshot({snapshot,reader:{lookup:async()=>{throw Error("unavailable");},search:async()=>[]}});
    expect(result.resolutions?.every(r=>r.status==="pending" && r.reason==="metadata_unavailable")).toBe(true);
  });
});

describe("manual match survives rescans",()=>{
  it("preserves the verified manual correction after renaming an existing file",async()=>{
    const snapshot=await scanCustomLibrary({reader:reader(),root,nativeDirectoryIds:[]});
    const first=snapshot.files[0]!;
    const details:CustomTitleDetails={title:{id:"tmdb_movie_99",tmdbId:99,type:"movie",title:"Corrected",originalTitle:"Corrected",year:2024,aliases:[]},seasons:[]};
    const prior={...snapshot,resolutions:[{fileId:first.fileId,status:"matched" as const,source:"manual" as const,details,seasonNumber:1,episodeNumber:1}]};
    const changed={...snapshot,files:snapshot.files.map(f=>f.fileId===first.fileId?{...f,path:"Renamed/"+f.name,titleHint:"Renamed"}:f)};
    const lookup=vi.fn(async()=>{throw Error("metadata down");});
    const resolved=await resolveCustomLibrarySnapshot({snapshot:changed,prior,reader:{lookup,search:async()=>[]}});
    expect(resolved.resolutions?.find(r=>r.fileId===first.fileId)).toMatchObject({status:"matched",source:"manual",details});
  });
});

import type {CustomDirectoryCheckpoint,CustomDirectoryCheckpointSink,CustomMediaReader as CheckpointReader} from "../src/custom-media-library/scanner.js";

describe("resumable directory inventory",()=>{
  function checkpoint(){
    let hash="";
    const entries=new Map<string,CustomDirectoryCheckpoint>();
    const sink:CustomDirectoryCheckpointSink={
      open:async h=>{if(h!==hash){hash=h;entries.clear();}return [...entries.values()];},
      save:async row=>{entries.set(row.directoryId,row);},
      clear:async()=>{entries.clear();},
    };
    return {sink,entries};
  }
  function fake(fail:boolean,changed=false){
    const read=vi.fn(async(id:string)=>{
      if(id==="movies")return {files:[],directories:[{id:"a",name:changed?"Renamed (2024) {tmdb-42}":"Example (2024) {tmdb-42}"},{id:"b",name:"Another (2024) {tmdb-43}"}]};
      if(id==="a"&&fail)throw Error("network");
      return {files:[mk(id+".mkv",id+"file")],directories:[]};
    });
    const reader:CheckpointReader={listCustomMediaDirectory:read,listTree:vi.fn(async()=>[]),listChildDirectories:vi.fn(async()=>[])};
    return {reader,read};
  }
  it("resumes completed directories but always refreshes the root",async()=>{
    const {sink,entries}=checkpoint();
    const first=fake(true);
    await expect(scanCustomLibrary({reader:first.reader,root,nativeDirectoryIds:[],checkpoint:sink})).rejects.toThrow("network");
    expect([...entries.keys()]).toEqual(["b"]);
    const second=fake(false);
    const result=await scanCustomLibrary({reader:second.reader,root,nativeDirectoryIds:[],checkpoint:sink});
    expect(result.resumed).toBe(true);
    expect(result.files.map(f=>f.fileId).sort()).toEqual(["afile","bfile"]);
    expect(second.read.mock.calls.map(c=>c[0])).toEqual(["movies","a","movies"]);
  });
  it("invalidates an interrupted inventory when the root membership/name changes",async()=>{
    const {sink}=checkpoint();
    await expect(scanCustomLibrary({reader:fake(true).reader,root,nativeDirectoryIds:[],checkpoint:sink})).rejects.toThrow();
    const second=fake(false,true);
    const result=await scanCustomLibrary({reader:second.reader,root,nativeDirectoryIds:[],checkpoint:sink});
    expect(result.resumed).toBeUndefined();
    expect(second.read.mock.calls.map(c=>c[0])).toContain("b");
  });
  it("a resumed scan cannot remove previously indexed unseen files or clear missing markers",async()=>{
    const snapshot=await scanCustomLibrary({reader:fake(false).reader,root,nativeDirectoryIds:[]});
    const prior={...snapshot,missingFileIds:[snapshot.files[0]!.fileId]};
    const result=await resolveCustomLibrarySnapshot({snapshot:{...snapshot,resumed:true,files:[]},prior,reader:{lookup:async()=>{throw Error("unexpected");},search:async()=>[]}});
    expect(result.files).toEqual(prior.files);
    expect(result.missingFileIds).toEqual(prior.missingFileIds);
  });
  it("rejects duplicate non-video IDs too, rather than trusting a partial list",async()=>{
    const bad:CheckpointReader={listChildDirectories:async()=>[],listTree:async()=>[mk("a.nfo","dup"),mk("b.nfo","dup")]};
    await expect(scanCustomLibrary({reader:bad,root,nativeDirectoryIds:[]})).rejects.toThrow("INVALID_FILE_ENTRY");
  });
});

describe("empty-inventory protection",()=>{
  it("requires a later fresh scan before hiding a previously populated category",async()=>{
    const prior=await scanCustomLibrary({reader:reader(),root,nativeDirectoryIds:[],now:()=>new Date("2026-11-29T00:00:00Z")});
    const metadata={lookup:async()=>{throw Error("unused");},search:async()=>[]};
    const empty={...prior,files:[],scannedAt:"2026-11-29T01:00:00Z"};
    const first=await resolveCustomLibrarySnapshot({snapshot:empty,prior,reader:metadata});
    expect(first.files).toEqual(prior.files);
    expect(first.emptyObservedAt).toEqual(empty.scannedAt);
    const tooSoon=await resolveCustomLibrarySnapshot({snapshot:{...empty,scannedAt:"2026-11-29T01:01:00Z"},prior:first,reader:metadata});
    expect(tooSoon.files).toEqual(prior.files);
    const confirmed=await resolveCustomLibrarySnapshot({snapshot:{...empty,scannedAt:"2026-11-29T01:06:00Z"},prior:tooSoon,reader:metadata});
    expect(confirmed.files).toEqual([]);
    expect(confirmed.emptyObservedAt).toBeUndefined();
  });
});

describe("real-world organized media filenames",()=>{
  const parse=(mediaType:"movie"|"anime"|"tv",dirs:string[],name:string)=>parseCustomMediaFile({mediaType,relativeDirectory:dirs,directoryId:"d",file:mk(name,"f")})!;
  it("reads tmdbid aliases and legacy bracket mismatch, without changing the filename",()=>{
    const regular=parse("anime",["紫川{tmdbid-153869}","Season 1"],"紫川.2021.S01E01.mkv");
    expect(regular).toMatchObject({titleHint:"紫川",tmdbIdHint:153869,seasonNumber:1,episodeNumber:1});
    expect(parse("movie",["侏罗纪公园（系列）"],"侏罗纪公.3.Jurassic.Park.III.2001 {tmdbid-331).iso")).toMatchObject({tmdbIdHint:331,yearHint:2001});
    expect(parse("movie",[],"Movie (2024) [TMDB_ID=42].mkv")).toMatchObject({tmdbIdHint:42,yearHint:2024});
    expect(parse("movie",["Movie {tmdb-42}"],"Movie {tmdbid-43}.iso").ambiguousId).toBe(true);
  });
  it("does not confuse numeric titles with release years",()=>{
    expect(parse("movie",["2012 (2009)"],"2012 (2009) 末日预言(港)[SGNB原盘].iso")).toMatchObject({titleHint:"2012",yearHint:2009});
    expect(parse("movie",[],"1917.2019.2160p.mkv")).toMatchObject({titleHint:"1917",yearHint:2019});
    expect(parse("movie",[],"2001 A Space Odyssey (1968).mkv")).toMatchObject({titleHint:"2001 A Space Odyssey",yearHint:1968});
  });
  it("parses collection members individually, including nested folders",()=>{
    expect(parse("movie",["侏罗纪公园（系列）"],"侏罗纪世界 (2015).iso")).toMatchObject({titleHint:"侏罗纪世界",yearHint:2015});
    expect(parse("movie",["刀锋战士（系列）"],"刀锋战士3：三位一体 (2004).iso")).toMatchObject({titleHint:"刀锋战士3:三位一体",yearHint:2004});
    expect(parse("movie",["刀锋战士（系列）","刀锋战士 (1998)"],"4K.mkv")).toMatchObject({titleHint:"刀锋战士",yearHint:1998});
  });
  it("accepts exact bilingual titles but refuses disagreement and wrong years",()=>{
    const file=parse("movie",[],"但丁密码 Inferno (2016) [sgNB_菜修_国配双语][CHD-30338][56.11GB].iso");
    expect(file).toMatchObject({titleHint:"但丁密码 Inferno",titleAlternatives:["但丁密码","Inferno"],yearHint:2016});
    const a={tmdbId:1,mediaType:"movie" as const,title:"但丁密码",originalTitle:"Inferno",year:2016};
    expect(matchCustomMediaFile(file,"movie",[a])).toMatchObject({status:"matched",tmdbId:1});
    expect(matchCustomMediaFile(file,"movie",[{...a,year:2000}])).toMatchObject({status:"pending",reason:"no_match"});
    expect(matchCustomMediaFile(file,"movie",[a,{...a,tmdbId:2,title:"Inferno",originalTitle:"Other"}])).toMatchObject({status:"matched",tmdbId:1});
    expect(matchCustomMediaFile(file,"movie",[{...a,originalTitle:"Other"},{...a,tmdbId:2,title:"Inferno",originalTitle:"Other"}])).toMatchObject({status:"pending",reason:"ambiguous"});
  });
  it("supports a unique year-qualified subtitle abbreviation without loose prefix matching",()=>{
    const file=parse("movie",["侏罗纪公园（系列）"],"侏罗纪世界2 (2018).iso");
    const a={tmdbId:1,mediaType:"movie" as const,title:"侏罗纪世界2：失落王国",year:2018};
    expect(matchCustomMediaFile(file,"movie",[a])).toMatchObject({status:"matched",tmdbId:1});
    expect(matchCustomMediaFile(file,"movie",[{...a,title:"侏罗纪世界20"}])).toMatchObject({status:"pending",reason:"no_match"});
    expect(matchCustomMediaFile(file,"movie",[a,{...a,tmdbId:2}])).toMatchObject({status:"pending",reason:"ambiguous"});
  });
  it("uses a nested independent TMDB identity, with only a verified unambiguous season",async()=>{
    const file=parse("anime",["紫川{tmdbid-153869}","S0 隐藏互动剧 (2022) [tmdb-256870]"],"紫川.隐藏互动剧.2022_EP09 笼中雀.mp4");
    expect(file).toMatchObject({tmdbIdHint:256870,seasonNumber:null,episodeNumber:9,seasonFromMetadata:true});
    const snapshot={root:{...root,mediaType:"anime" as const},scannedAt:"2026-11-29T00:00:00Z",directories:2,files:[file]};
    const title={id:"tmdb_tv_256870",tmdbId:256870,type:"anime" as const,title:"Special",originalTitle:"Special",year:2022,aliases:[]};
    const lookup=vi.fn(async()=>({title,seasons:[{seasonNumber:1,totalEpisodes:9,latestAiredEpisode:9}]}));
    const result=await resolveCustomLibrarySnapshot({snapshot,reader:{lookup,search:async()=>[]}});
    expect(result.resolutions?.[0]).toMatchObject({status:"matched",seasonNumber:1,episodeNumber:9});
    const ambiguous=await resolveCustomLibrarySnapshot({snapshot,reader:{lookup:async()=>({title,seasons:[{seasonNumber:1,totalEpisodes:9,latestAiredEpisode:9},{seasonNumber:2,totalEpisodes:9,latestAiredEpisode:9}]}),search:async()=>[]}});
    expect(ambiguous.resolutions?.[0]).toMatchObject({status:"pending",reason:"episode_not_in_metadata"});
  });
});

import {pendingCustomMediaSnapshot} from "../src/custom-media-library/scanner.js";
describe("retry pending metadata without scanning cloud",()=>{
  it("reparses old pending paths but excludes existing matches and missing files",()=>{
    const file=parseCustomMediaFile({mediaType:"movie",relativeDirectory:["侏罗纪公园（系列）"],directoryId:"d",file:mk("侏罗纪世界 (2015).iso","pending")})!;
    const stale={...file,titleHint:"侏罗纪公园（系列）",yearHint:null};
    const title:CustomTitleDetails["title"]={id:"tmdb_movie_42",tmdbId:42,type:"movie",title:"Existing",originalTitle:"Existing",year:2024,aliases:[]};
    const snapshot={root,scannedAt:"2026-11-29T00:00:00Z",directories:3,
      files:[stale,{...stale,fileId:"matched"},{...stale,fileId:"missing"}],
      resolutions:[{fileId:"pending",status:"pending" as const,reason:"no_match" as const},{fileId:"matched",status:"matched" as const,details:{title,seasons:[]}}],
      missingFileIds:["missing"]};
    const pending=pendingCustomMediaSnapshot(snapshot);
    expect(pending.scannedAt).toBe(snapshot.scannedAt);
    expect(pending.files).toHaveLength(1);
    expect(pending.files[0]).toMatchObject({fileId:"pending",titleHint:"侏罗纪世界",yearHint:2015});
    expect(snapshot.files[0]!.titleHint).toBe("侏罗纪公园（系列）");
  });
});

describe("second-pass real library naming",()=>{
  const parse=(mediaType:"movie"|"anime"|"tv",dirs:string[],name:string)=>parseCustomMediaFile({mediaType,relativeDirectory:dirs,directoryId:"d",file:mk(name,"f")})!;
  it("uses collection ordering aliases without deleting legitimate numeric titles",()=>{
    const fast=parse("movie",["速度与激情（系列）","1 The Fast And The Furious (2001)"],"The Fast And The Furious 2001 ULTRAHD Blu-Ray.iso");
    expect(fast.titleAlternatives).toContain("The Fast And The Furious");
    expect(matchCustomMediaFile(fast,"movie",[{tmdbId:1,mediaType:"movie",title:"速度与激情",originalTitle:"The Fast and the Furious",year:2001}])).toMatchObject({status:"matched",tmdbId:1});
    expect(parse("movie",[],"12 Angry Men (1957).mkv").titleHint).toBe("12 Angry Men");
  });
  it("splits numbered Han/Latin titles and strips embedded release annotations",()=>{
    const tf=parse("movie",["变形金刚（系列）"],"变形金刚2：卷土重来 Transformers - Revenge of the Fallen (2009).iso");
    expect(tf.titleAlternatives).toContain("Transformers - Revenge of the Fallen");
    expect(tf.titleAlternatives).toContain("变形金刚:卷土重来");
    const hp=parse("movie",["哈利·波特（系列）"],"哈利·波特与密室][国粤台三音轨 BDJ菜单修改] Harry Potter and the Chamber of Secrets 2002 TW UHD BluRay.iso");
    expect(hp.titleAlternatives).toContain("Harry Potter and the Chamber of Secrets");
    expect(hp.titleAlternatives).toContain("哈利·波特与密室");
    expect(parse("movie",["X战警（系列）"],"X战警1：X-Men (2000).iso").titleAlternatives).toContain("X-Men");
  });
  it("accepts a year-verified TMDB alternate title from the targeted fallback",async()=>{
    const file=parse("movie",["灵魂战车（系列）"],"灵魂战车 (2007).iso");
    const snapshot={root,scannedAt:"2026-11-29T00:00:00Z",directories:1,files:[file]};
    const title={id:"tmdb_movie_42",tmdbId:42,type:"movie" as const,title:"恶灵骑士",originalTitle:"Ghost Rider",year:2007,aliases:[]};
    const fallback=vi.fn(async()=>[{tmdbId:42,mediaType:"movie" as const,title:"恶灵骑士",originalTitle:"Ghost Rider",year:2007,aliases:["灵魂战车"]}]);
    const result=await resolveCustomLibrarySnapshot({snapshot,reader:{search:async()=>[],lookup:async()=>({title,seasons:[]}),searchMovieFallback:fallback}});
    expect(result.resolutions?.[0]).toMatchObject({status:"matched",details:{title}});
    expect(fallback).toHaveBeenCalledTimes(1);
  });
  it("resolves explicit continuous episodes only against a sole regular season",async()=>{
    const file=parse("anime",["凡人修仙传 (2020)"],"FR.EP001.4K.HEVC-GM.mp4");
    expect(file).toMatchObject({seasonNumber:null,episodeNumber:1,seasonFromMetadata:true});
    const snapshot={root:{...root,mediaType:"anime" as const},scannedAt:"2026-11-29T00:00:00Z",directories:1,files:[file]};
    const title={id:"tmdb_tv_42",tmdbId:42,type:"anime" as const,title:"凡人修仙传",originalTitle:"凡人修仙传",year:2020,aliases:[]};
    const search=async()=>[{tmdbId:42,mediaType:"tv" as const,title:title.title,year:2020}];
    const result=await resolveCustomLibrarySnapshot({snapshot,reader:{search,lookup:async()=>({title,seasons:[{seasonNumber:0,totalEpisodes:4,latestAiredEpisode:4},{seasonNumber:1,totalEpisodes:211,latestAiredEpisode:203}]})}});
    expect(result.resolutions?.[0]).toMatchObject({status:"matched",seasonNumber:1,episodeNumber:1});
    const outside=await resolveCustomLibrarySnapshot({snapshot:{...snapshot,files:[{...file,episodeNumber:999}]},reader:{search,lookup:async()=>({title,seasons:[{seasonNumber:1,totalEpisodes:211,latestAiredEpisode:203}]})}});
    expect(outside.resolutions?.[0]).toMatchObject({status:"pending",reason:"episode_not_in_metadata"});
    const gala=parse("tv",["春晚","2026"],"纯享：AI机器人联合武术学校上演《武BOT》 臻彩MAX+ 4K.mkv");
    expect(gala).toMatchObject({seasonNumber:null,episodeNumber:null});
  });
  it("requests verified season zero without modifying native acquisition metadata",async()=>{
    const file=parse("anime",["紫川 (2021)","隐藏互动剧"],"紫川.S00E01.2160p.WEB-DL.mkv");
    const snapshot={root:{...root,mediaType:"anime" as const},scannedAt:"2026-11-29T00:00:00Z",directories:1,files:[file]};
    const title={id:"tmdb_tv_42",tmdbId:42,type:"anime" as const,title:"紫川",originalTitle:"紫川",year:2021,aliases:[]};
    const lookup=vi.fn(async()=>({title,seasons:[{seasonNumber:0,totalEpisodes:9,latestAiredEpisode:9}]}));
    const result=await resolveCustomLibrarySnapshot({snapshot,reader:{search:async()=>[{tmdbId:42,mediaType:"tv",title:"紫川",year:2021}],lookup}});
    expect(lookup).toHaveBeenCalledWith("tv",42,true);
    expect(result.resolutions?.[0]).toMatchObject({status:"matched"});
  });
});

import {customMediaVersionTags} from "../src/custom-media-library/version-label.js";
describe("filename-declared version labels and common episode notation",()=>{
  it("retains independently declared edition, source, quality and audio labels",()=>{
    expect(customMediaVersionTags("Movie.2016.Directors.Cut.IMAX.2160p.UHD.BluRay.HDR10+.HEVC.Atmos.TrueHD.7.1.iso"))
      .toEqual(["4K","原盘 ISO","导演剪辑版","IMAX","HDR10+","HEVC","Atmos","TrueHD"]);
    expect(customMediaVersionTags("Movie.Extended.Theatrical.2in1.1080p.BluRay.mkv")).toEqual(["1080P","Blu-ray","加长版","剧场版","双版本"]);
    expect(customMediaVersionTags("HDRmovie.AV1story.2016.mkv")).toEqual([]);
  });
  it("supports common explicit season and episode forms, not resolution or multiple episodes",()=>{
    const parse=(name:string)=>parseCustomMediaFile({mediaType:"tv",relativeDirectory:["Series (2024)"],directoryId:"d",file:mk(name,"f")});
    for(const name of ["Series.S01.E02.mkv","Series.1x02.mkv","Series.Season1.Episode2.mkv"]){
      expect(parse(name)).toMatchObject({seasonNumber:1,episodeNumber:2});
    }
    expect(parse("Series.S01.E02-E03.mkv")).toMatchObject({seasonNumber:null,episodeNumber:null});
    expect(parse("Series.1x02-03.mkv")).toMatchObject({seasonNumber:null,episodeNumber:null});
    expect(parse("Series.1920x1080.mkv")).toMatchObject({seasonNumber:null,episodeNumber:null});
  });
});
