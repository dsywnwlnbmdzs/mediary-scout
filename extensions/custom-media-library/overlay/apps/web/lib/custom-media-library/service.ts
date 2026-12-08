import "server-only";
import pg from "pg";
import { randomUUID } from "node:crypto";
import {
  CustomMediaSnapshotStore, discoverCustomLibraryRoots, scanCustomLibrary, resolveCustomLibrarySnapshot,
  createTmdbMetadataProvider, createTmdbSearchProvider, prepareMovieTarget, prepareSeriesTarget,
  projectCustomMedia, emptyCustomMediaProjection, withCustomMediaCatalog, parseEmbyItemId,
  type CustomMediaReader, type CustomLibrarySnapshot, type CustomMetadataReader, type CustomMediaProjection,
  type TrackedSeasonState, type WorkflowRepository,
} from "@media-track/workflow";
import { isDemoMode } from "../demo-mode";
import {
  createScanExecutorForStorage, getAccountScopedSettings, getWorkflowRepository, getTmdbAccesses,
  postgresConnectionString, isUpdateInProgress,
} from "../workflow-runtime";

type Job = {job_id:string;storage_id:string;status:string;stage:string;done:number;total:number;updated_at:Date};
type State = {pool:pg.Pool;store:CustomMediaSnapshotStore;ready?:Promise<void>};
const globalState=globalThis as typeof globalThis & {__customMediaLibraryState?:State};
function state():State {
  if(!globalState.__customMediaLibraryState) {
    const pool=new pg.Pool({connectionString:postgresConnectionString(),max:8,connectionTimeoutMillis:5000});
    globalState.__customMediaLibraryState={pool,store:new CustomMediaSnapshotStore(pool)};
  }
  return globalState.__customMediaLibraryState;
}
async function ready():Promise<State> {
  const s=state();
  s.ready??=(async()=>{
    await s.store.ensureSchema();
    await s.pool.query("CREATE TABLE IF NOT EXISTS custom_media_scan_jobs ("+
      "account_id text NOT NULL,storage_id text NOT NULL,job_id text NOT NULL,status text NOT NULL,"+
      "stage text NOT NULL,done integer NOT NULL,total integer NOT NULL,updated_at timestamptz NOT NULL,"+
      "PRIMARY KEY(account_id,storage_id))");
  })().catch(error=>{delete s.ready;throw error;});
  await s.ready;
  return s;
}
const supported=(provider:string)=>provider==="pan115" || provider==="quark";
function readonlyReader(executor:ReturnType<typeof createScanExecutorForStorage>):CustomMediaReader {
  return {listChildDirectories:id=>executor.listChildDirectories(id),listTree:input=>executor.listTree(input)};
}
function summarize(s:CustomLibrarySnapshot) {
  const resolutions=s.resolutions??[];
  const matched=resolutions.filter(r=>r.status==="matched").length;
  return {name:s.root.name,storageId:s.root.storageId,directoryId:s.root.directoryId,
    files:s.files.length,matched,pending:s.files.length-matched,scannedAt:s.scannedAt};
}
export interface CustomMediaDriveView {
  id:string;label:string;provider:string;active:boolean;
  job:{status:string;stage:string;done:number;total:number}|null;
  libraries:Array<ReturnType<typeof summarize>>;
}
export async function getCustomMediaStatus(accountId:string):Promise<CustomMediaDriveView[]> {
  const s=await ready();
  const drives=(await getWorkflowRepository().listConnectedStorages(accountId)).filter(d=>supported(d.provider));
  const [snapshots,jobs]=await Promise.all([
    s.store.list(accountId),
    s.pool.query<Job>("SELECT job_id,storage_id,status,stage,done,total,updated_at FROM custom_media_scan_jobs WHERE account_id=$1",[accountId]),
  ]);
  return drives.map(d=>{
    const job=jobs.rows.find(j=>j.storage_id===d.id);
    return {id:d.id,label:d.provider==="pan115"?"115 网盘":"夸克网盘",provider:d.provider,active:d.status==="active",
      job:job?{status:job.status==="running" && Date.now()-new Date(job.updated_at).getTime()>120000?"interrupted":job.status,
        stage:job.stage,done:job.done,total:job.total}:null,
      libraries:snapshots.filter(snap=>snap.root.storageId===d.id).map(summarize)};
  });
}

export async function startCustomMediaScan(accountId:string,storageId:string):Promise<{ok:boolean;message:string}> {
  if(isUpdateInProgress()) return {ok:false,message:"正在更新，请稍后扫描。"};
  const repo=getWorkflowRepository();
  const drive=(await repo.listConnectedStorages(accountId)).find(d=>d.id===storageId && supported(d.provider) && d.status==="active");
  if(!drive) return {ok:false,message:"网盘未连接或已掉线。"};
  const s=await ready();
  const client=await s.pool.connect();
  const lockKey=JSON.stringify(["custom-media-scan",accountId,storageId]);
  let held=false;
  const jobId=randomUUID();
  const unlock=async()=>{
    try {if(held) await client.query("SELECT pg_advisory_unlock(hashtextextended($1,0))",[lockKey]);}
    finally {client.release();}
  };
  try {
    const locked=await client.query<{locked:boolean}>("SELECT pg_try_advisory_lock(hashtextextended($1,0)) AS locked",[lockKey]);
    held=locked.rows[0]?.locked===true;
    if(!held) {await unlock();return {ok:false,message:"该网盘已有扫描任务。"};}
    await client.query("INSERT INTO custom_media_scan_jobs(account_id,storage_id,job_id,status,stage,done,total,updated_at) "+
      "VALUES($1,$2,$3,'running','发现媒体目录',0,0,now()) ON CONFLICT(account_id,storage_id) DO UPDATE SET "+
      "job_id=EXCLUDED.job_id,status=EXCLUDED.status,stage=EXCLUDED.stage,done=0,total=0,updated_at=now()",
      [accountId,storageId,jobId]);
  } catch {await unlock();return {ok:false,message:"无法启动扫描任务。"};}
  const abort=new AbortController();
  const update=async(status:string,stage:string,done:number,total:number)=>{
    const result=await client.query("UPDATE custom_media_scan_jobs SET status=$4,stage=$5,done=$6,total=$7,updated_at=now() "+
      "WHERE account_id=$1 AND storage_id=$2 AND job_id=$3",[accountId,storageId,jobId,status,stage,done,total]);
    if(result.rowCount!==1) throw Error("CUSTOM_MEDIA_JOB_LOST");
  };
  const heartbeat=setInterval(()=>{
    void client.query("UPDATE custom_media_scan_jobs SET updated_at=now() WHERE account_id=$1 AND storage_id=$2 AND job_id=$3",
      [accountId,storageId,jobId]).then(r=>{if(r.rowCount!==1) abort.abort();}).catch(()=>abort.abort());
  },15000);
  heartbeat.unref();
  void (async()=>{
    try {
      const nativeDirectoryIds=[drive.rootCid,drive.moviesCid,drive.tvCid,drive.animeCid].filter((cid):cid is string=>Boolean(cid));
      const roots=await discoverCustomLibraryRoots({reader:readonlyReader(createScanExecutorForStorage(drive)),accountId,storageId,
        accountRootId:"0",nativeDirectoryIds});
      const accesses=await getTmdbAccesses(getAccountScopedSettings(accountId));
      const metadata=createTmdbMetadataProvider(accesses);
      const search=createTmdbSearchProvider(accesses,{tvDetailsLimit:0});
      const metadataReader:CustomMetadataReader={
        search:query=>search.searchMedia({query}),
        lookup:async(kind,tmdbId)=>kind==="movie"
          ? {...await prepareMovieTarget({tmdbId,qualityPreference:"4K",metadataProvider:metadata}),seasons:[]}
          : prepareSeriesTarget({tmdbId,qualityPreference:"4K",metadataProvider:metadata}),
      };
      for(const root of roots) {
        abort.signal.throwIfAborted();
        await update("running","扫描 "+root.name,0,0);
        const snapshot=await scanCustomLibrary({reader:readonlyReader(createScanExecutorForStorage(drive)),root,nativeDirectoryIds,signal:abort.signal});
        await update("running","识别 "+root.name,0,snapshot.files.length);
        const resolved=await resolveCustomLibrarySnapshot({snapshot,reader:metadataReader,prior:await s.store.get(root),signal:abort.signal,
          onProgress:(done,total)=>update("running","识别 "+root.name,done,total)});
        abort.signal.throwIfAborted();
        const current=(await repo.listConnectedStorages(accountId)).find(d=>d.id===storageId && d.status==="active" && d.providerUid===drive.providerUid);
        if(!current) throw Error("CUSTOM_MEDIA_STORAGE_CHANGED");
        await s.store.save(resolved);
      }
      await update("completed","扫描完成",3,3);
    } catch(error) {
      // No cloud URLs, credentials or upstream payloads in the client-facing status.
      const message=error instanceof Error?error.message:"";
      const stage=message.startsWith("CUSTOM_MEDIA_DIRECTORY_NOT_UNIQUE")?"目录不存在或名称重复":message.startsWith("CUSTOM_MEDIA_SCAN_LIMIT")?"扫描达到安全上限":"扫描失败，请检查网盘连接后重试";
      await update("failed",stage,0,0).catch(()=>undefined);
    } finally {clearInterval(heartbeat);await unlock().catch(()=>undefined);}
  })();
  return {ok:true,message:"已开始只读扫描。"};
}

/** DB-only reads on normal web / playback requests; never scan cloud storage here. */
export async function getCustomMediaProjection(scope:{accountId:string;connectedStorageId:string|null},nativeStates:readonly TrackedSeasonState[]):Promise<CustomMediaProjection> {
  if(isDemoMode()||!process.env.MEDIA_TRACK_POSTGRES_URL||!scope.accountId||scope.accountId==="acct_unauthenticated")return emptyCustomMediaProjection();
  try {
    const s=await ready();
    const [snapshots,storages]=await Promise.all([s.store.list(scope.accountId),getWorkflowRepository().listConnectedStorages(scope.accountId)]);
    return projectCustomMedia({snapshots,storages,accountId:scope.accountId,storageId:scope.connectedStorageId,nativeStates});
  } catch {
    return emptyCustomMediaProjection();
  }
}

/** Only the Emby route may use this adapter. Public artwork matches the existing
 * upstream image contract, with no access to the user's indexed file paths. */
export function getCustomMediaEmbyRepository(native:WorkflowRepository,imageItemId?:string):WorkflowRepository {
  if(isDemoMode()||!process.env.MEDIA_TRACK_POSTGRES_URL)return native;
  return withCustomMediaCatalog(native,{
    load:getCustomMediaProjection,
    markMissing:async row=>{await (await ready()).store.markFileMissing(row.root,row.file.fileId);},
    ...(imageItemId?{artwork:async()=>{
      const ref=parseEmbyItemId(imageItemId);
      if(!ref||ref.kind==="library")return null;
      const type=ref.kind==="movie"?"movie":ref.mediaType;
      const title=await (await ready()).store.findArtwork(ref.tmdbId,type);
      if(!title)return null;
      return {accountId:"",connectedStorageId:null,title,
        season:{id:"custom-media:artwork",mediaTitleId:title.id,seasonNumber:1,status:"completed" as const,
          qualityPreference:"",storageDirectoryId:"",totalEpisodes:1,latestAiredEpisode:1,latestAiredSource:"metadata" as const},episodes:[]};
    }}:{}),
  });
}
