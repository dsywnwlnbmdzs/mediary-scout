import {describe,it,expect} from "vitest";
import {scanCustomLibrary,type CustomLibraryRoot,type CustomMediaReader} from "../src/custom-media-library/scanner.js";
const root:CustomLibraryRoot={accountId:"a",storageId:"s",directoryId:"movies",mediaType:"movie",name:"Movies"};
describe("5000 video capacity (sidecars counted separately)",()=>{
 it("indexes 5000 videos across 5000 folders with 30000 sidecar files",async()=>{
  const make=(path:string,id:string,sizeBytes=1024)=>({path,providerFileId:id,sizeBytes});
  const r:CustomMediaReader={
   listChildDirectories:async()=>[],
   listTree:async()=>[],
   listCustomMediaDirectory:async id=>id==="movies"?{files:[],directories:Array.from({length:5000},(_,i)=>({id:"dir"+i,name:"Movie "+i+" (2024)"}))}:{
    directories:[],files:[make("Movie.mkv",id+"-v",1024**3),...["Movie.nfo","poster.jpg","fanart.jpg","Movie.zh.srt","Movie.en.srt","thumb.jpg"].map((name,i)=>make(name,id+"-s"+i))]
   }
  };
  const snap=await scanCustomLibrary({reader:r,root,nativeDirectoryIds:[],limits:{maxFiles:5000,maxDirectories:6500}});
  expect(snap.files).toHaveLength(5000);expect(snap.directories).toBe(5001);
  expect(snap.files.every(f=>f.name.endsWith(".mkv"))).toBe(true);
  await expect(scanCustomLibrary({reader:r,root,nativeDirectoryIds:[],limits:{maxFiles:4999,maxDirectories:6500}})).rejects.toThrow("SCAN_LIMIT");
 },30000);
});
