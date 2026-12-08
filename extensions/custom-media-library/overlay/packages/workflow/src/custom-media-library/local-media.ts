import {createHash} from "node:crypto";
import type {ConnectedStorage} from "../account-credentials.js";
import type {WorkflowRepository} from "../repository.js";
import type {PlaybackProgress} from "../domain.js";
import type {CustomLibraryRoot,CustomLibrarySnapshot,CustomMediaFile} from "./scanner.js";

export const LOCAL_MEDIA_LIBRARY_ID="lib_other";
export type LocalMediaProgress=Pick<PlaybackProgress,"positionTicks"|"durationTicks"|"played"|"playCount"|"lastPlayedAt">;
export interface LocalMediaEntry {
  id:string;root:CustomLibraryRoot;file:CustomMediaFile;storage:ConnectedStorage;
  name:string;recordedAt:string;folders:Array<{id:string;name:string}>;
  progress:LocalMediaProgress|null;
}
const hash=(parts:unknown[])=>createHash("sha256").update(JSON.stringify(parts)).digest("hex");
export const localMediaId=(accountId:string,storageId:string,fileId:string)=>"local_"+hash([accountId,storageId,fileId]);
export const isLocalMediaId=(id:string)=>/^local_[0-9a-f]{64}$/.test(id);
const category={movie:"电影",tv:"电视剧",anime:"动漫"} as const;

/** Unresolved videos remain playable, with no invented TMDB ID or episode. */
export function projectLocalMedia(input:{
  accountId:string;storageId?:string|null|undefined;snapshots:readonly CustomLibrarySnapshot[];
  storages:readonly ConnectedStorage[];progress?:ReadonlyMap<string,LocalMediaProgress>;
}):LocalMediaEntry[]{
  const drives=new Map(input.storages.filter(d=>d.accountId===input.accountId&&d.status==="active"&&
    (d.provider==="pan115"||d.provider==="quark")&&(!input.storageId||d.id===input.storageId)).map(d=>[d.id,d]));
  const matched=new Set<string>(),missing=new Set<string>();
  for(const s of input.snapshots){
    if(s.root.accountId!==input.accountId||!drives.has(s.root.storageId))continue;
    for(const m of s.resolutions??[])if(m.status==="matched")matched.add(localMediaId(input.accountId,s.root.storageId,m.fileId));
    for(const id of s.missingFileIds??[])missing.add(localMediaId(input.accountId,s.root.storageId,id));
  }
  const out=new Map<string,LocalMediaEntry>();
  for(const s of input.snapshots){
    if(s.root.accountId!==input.accountId)continue;
    const storage=drives.get(s.root.storageId);
    if(!storage)continue;
    for(const file of s.files){
      if(!file.fileId||!file.directoryId||!file.name||!Number.isFinite(file.sizeBytes)||file.sizeBytes<=0)continue;
      const id=localMediaId(input.accountId,storage.id,file.fileId);
      if(matched.has(id)||missing.has(id)||out.has(id))continue;
      const parts=file.path.split("/");
      if(parts.pop()!==file.name||parts.some(n=>!n||n==="."||n===".."))continue;
      const names=[storage.label||(storage.provider==="pan115"?"115 网盘":"夸克网盘"),category[s.root.mediaType],...parts];
      const folders=names.map((name,i)=>({name,id:"localdir_"+hash([input.accountId,storage.id,...(i===0?[]:[s.root.mediaType,...parts.slice(0,i-1)])])}));
      out.set(id,{id,root:s.root,file,storage,name:file.localNfo?.title??file.name.replace(/\.[^.]+$/,""),recordedAt:s.scannedAt,folders,
        progress:input.progress?.get(id)??null});
    }
  }
  return [...out.values()];
}
export interface LocalMediaSource {
  load(accountId:string):Promise<LocalMediaEntry[]>;
  markMissing(row:LocalMediaEntry):Promise<void>;
  saveProgress(accountId:string,id:string,progress:LocalMediaProgress):Promise<void>;
}
const sources=new WeakMap<WorkflowRepository,{source:LocalMediaSource;loaded:Map<string,LocalMediaEntry>}>();
export function registerLocalMediaSource(repo:WorkflowRepository,source:LocalMediaSource):void{
  sources.set(repo,{source,loaded:new Map()});
}
export async function readLocalMedia(repo:WorkflowRepository,accountId:string):Promise<LocalMediaEntry[]>{
  const s=sources.get(repo);
  if(!s||!accountId||accountId==="acct_unauthenticated")return [];
  try{
    const rows=(await s.source.load(accountId)).filter(r=>r.root.accountId===accountId&&r.storage.accountId===accountId&&r.storage.status==="active"&&
      r.id===localMediaId(accountId,r.storage.id,r.file.fileId));
    for(const row of rows)s.loaded.set(row.id,row);
    return rows;
  }catch{return [];}
}
export async function markLocalMediaMissing(repo:WorkflowRepository,input:{trackedSeasonId:string;storageId:string;fileId:string}):Promise<void>{
  const s=sources.get(repo),row=s?.loaded.get(input.trackedSeasonId);
  if(!s||!row||row.storage.id!==input.storageId||row.file.fileId!==input.fileId)return;
  await s.source.markMissing(row).catch(()=>undefined);
  s.loaded.delete(row.id);
}
export async function updateLocalMediaProgress(repo:WorkflowRepository,accountId:string,id:string,
  update:(previous:LocalMediaProgress|null)=>LocalMediaProgress):Promise<LocalMediaProgress|null>{
  const s=sources.get(repo);
  if(!s)return null;
  const row=(await readLocalMedia(repo,accountId)).find(r=>r.id===id);
  if(!row)return null;
  const next=update(row.progress);
  await s.source.saveProgress(accountId,id,next);
  return next;
}
export interface LocalMediaFolder {id:string;name:string;parentId:string;ancestors:string[];childCount:number}
export function localMediaFolders(rows:readonly LocalMediaEntry[]):Map<string,LocalMediaFolder>{
  const folders=new Map<string,LocalMediaFolder>(),children=new Map<string,Set<string>>();
  for(const row of rows){
    const ancestors=[LOCAL_MEDIA_LIBRARY_ID];
    for(const folder of row.folders){
      const parentId=ancestors.at(-1)!;
      if(!folders.has(folder.id))folders.set(folder.id,{...folder,parentId,ancestors:[...ancestors],childCount:0});
      const list=children.get(parentId)??new Set<string>();list.add(folder.id);children.set(parentId,list);
      ancestors.push(folder.id);
    }
    const parent=ancestors.at(-1)!;
    const list=children.get(parent)??new Set<string>();list.add(row.id);children.set(parent,list);
  }
  for(const folder of folders.values())folder.childCount=children.get(folder.id)?.size??0;
  return folders;
}
