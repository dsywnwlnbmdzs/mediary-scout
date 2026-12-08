import {describe,expect,it} from "vitest";
import pg from "pg";
import {randomUUID} from "node:crypto";
import {CustomMediaSnapshotStore} from "../src/custom-media-library/snapshot-store.js";
import type {CustomLibrarySnapshot,CustomMediaFile} from "../src/custom-media-library/scanner.js";
import type {MediaTitle} from "../src/domain.js";

const connectionString=process.env.MEDIA_TRACK_POSTGRES_URL;
const d=connectionString?describe:describe.skip;
d("Independent custom-media PostgreSQL persistence",()=>{
  it("atomically saves snapshots, rejects stale scans, isolates accounts and preserves manual matches while marking missing",async()=>{
    const pool=new pg.Pool({connectionString});
    const store=new CustomMediaSnapshotStore(pool);
    const accountId="custom_test_"+randomUUID(),root={accountId,storageId:"s115",directoryId:"dir",mediaType:"movie" as const,name:"我的媒体库/电影"};
    const file:CustomMediaFile={fileId:"f1",directoryId:"parent",path:"Example/f1.mkv",name:"f1.mkv",sizeBytes:1000,titleHint:"Example",yearHint:2024,tmdbIdHint:null,seasonNumber:1,episodeNumber:1,quality:null};
    const title:MediaTitle={id:"tmdb_movie_42",tmdbId:42,type:"movie",title:"Example",originalTitle:"Example",year:2024,aliases:[]};
    const snap:CustomLibrarySnapshot={root,scannedAt:"2026-11-29T00:00:00Z",directories:1,files:[file],resolutions:[{fileId:"f1",status:"pending",reason:"no_match"}]};
    try{
      expect(await store.save(snap)).toBe(true);
      expect(await store.save({...snap,scannedAt:"2026-11-28T00:00:00Z",files:[]})).toBe(false);
      expect(await store.list(accountId+"other")).toEqual([]);
      expect(await store.setManualResolution(root,{fileId:"f1",status:"matched",source:"manual",details:{title,seasons:[]},seasonNumber:1,episodeNumber:1})).toBe(true);
      expect((await store.get(root))?.resolutions?.[0]).toMatchObject({source:"manual",details:{title}});
      await store.markFileMissing(root,"unknown");
      expect((await store.get(root))?.missingFileIds).toBeUndefined();
      await store.markFileMissing(root,"f1");
      await store.markFileMissing(root,"f1");
      expect((await store.get(root))?.missingFileIds).toEqual(["f1"]);
      expect(await store.setManualResolution(root,{fileId:"f1",status:"matched",source:"manual",details:{title,seasons:[]}})).toBe(false);
      expect(await store.save({...snap,scannedAt:"2026-11-30T00:00:00Z"})).toBe(true);
      expect((await store.get(root))?.missingFileIds).toBeUndefined();
    }finally{
      await pool.query("DELETE FROM custom_media_library_snapshots WHERE account_id=$1",[accountId]).catch(()=>undefined);
      await pool.end();
    }
  },10000);
});

import {CustomMediaCheckpointStore} from "../src/custom-media-library/checkpoint-store.js";
d("Custom scan checkpoint persistence",()=>{
  it("isolates checkpoint generations and discards mismatched root fingerprints",async()=>{
    const pool=new pg.Pool({connectionString});
    const accountId="custom_checkpoint_"+randomUUID();
    const root={accountId,storageId:"s115",directoryId:"root",mediaType:"movie" as const,name:"我的媒体库/电影"};
    const a=new CustomMediaCheckpointStore(pool,root),b=new CustomMediaCheckpointStore(pool,{...root,accountId:accountId+"other"});
    const entry={directoryId:"child",parents:["Example"],listing:{files:[{providerFileId:"f",path:"a.mkv",sizeBytes:1}],directories:[]}};
    try{
      expect(await a.open("one")).toEqual([]);
      await a.save(entry);
      expect(await new CustomMediaCheckpointStore(pool,root).open("one")).toEqual([entry]);
      expect(await b.open("one")).toEqual([]);
      expect(await a.open("two")).toEqual([]);
      expect(await a.open("one")).toEqual([]);
    }finally{
      await pool.query("DELETE FROM custom_media_scan_checkpoints WHERE account_id=$1 OR account_id=$2",[accountId,accountId+"other"]).catch(()=>undefined);
      await pool.end();
    }
  },10000);
});

d("Re-identify a persisted pending subset",()=>{
  it("preserves scan time, other matches, membership and concurrent missing flags",async()=>{
    const pool=new pg.Pool({connectionString});
    const store=new CustomMediaSnapshotStore(pool);
    const accountId="custom_rematch_"+randomUUID(),root={accountId,storageId:"s115",directoryId:"root",mediaType:"movie" as const,name:"电影"};
    const file:CustomMediaFile={fileId:"pending",directoryId:"parent",path:"Example.mkv",name:"Example.mkv",sizeBytes:1,titleHint:"Wrong",yearHint:null,tmdbIdHint:null,seasonNumber:1,episodeNumber:1,quality:null};
    const title:MediaTitle={id:"tmdb_movie_42",tmdbId:42,type:"movie",title:"Example",originalTitle:"Example",year:2024,aliases:[]};
    const matched={fileId:"already",status:"matched" as const,source:"manual" as const,details:{title,seasons:[]}};
    const snap:CustomLibrarySnapshot={root,scannedAt:"2026-11-29T00:00:00Z",directories:2,files:[file,{...file,fileId:"already"}],resolutions:[{fileId:"pending",status:"pending",reason:"no_match"},matched]};
    try{
      await store.save(snap);
      const subset:CustomLibrarySnapshot={root,scannedAt:snap.scannedAt,directories:2,files:[{...file,titleHint:"Example"}],
        resolutions:[{fileId:"pending",status:"matched",details:{title,seasons:[]}}]};
      await store.markFileMissing(root,"already");
      expect(await store.refreshPending(subset)).toBe(true);
      const updated=await store.get(root);
      expect(updated?.scannedAt).toBe(snap.scannedAt);
      expect(updated?.files.map(f=>f.fileId)).toEqual(["pending","already"]);
      expect(updated?.files[0]?.titleHint).toBe("Example");
      expect(updated?.resolutions).toContainEqual(matched);
      expect(updated?.missingFileIds).toEqual(["already"]);
      expect(await store.refreshPending(subset)).toBe(false);
    }finally{
      await pool.query("DELETE FROM custom_media_library_snapshots WHERE account_id=$1",[accountId]).catch(()=>undefined);
      await pool.end();
    }
  },10000);
});
