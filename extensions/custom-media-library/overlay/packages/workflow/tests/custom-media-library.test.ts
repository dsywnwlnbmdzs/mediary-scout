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
