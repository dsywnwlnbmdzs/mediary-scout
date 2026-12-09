import { createHash } from "node:crypto";
import {customMediaVersionLabel} from "./version-label.js";
import { episodeCode, type EpisodeCopy, type MediaTitle, type MediaType } from "../domain.js";
import type { ConnectedStorage } from "../account-credentials.js";
import type { TrackedSeasonState, WorkflowRepository } from "../repository.js";
import { normalizeScope, type ScopeArg } from "../workflow-scope.js";
import type { CustomLibraryRoot, CustomLibrarySnapshot, CustomMediaFile } from "./scanner.js";
import {isLocalMediaId,markLocalMediaMissing,registerLocalMediaSource,type LocalMediaSource} from "./local-media.js";

const PREFIX="custom-media:";
export const isCustomMediaProjectionId=(id:string)=>id.startsWith(PREFIX);
export function customMediaTitleKey(type:MediaType,tmdbId:number):string {
  return (type==="movie"?"movie":"tv")+":"+tmdbId;
}
export interface CustomProjectedFile {
  root:CustomLibraryRoot;
  file:CustomMediaFile;
  state:TrackedSeasonState;
  copy:EpisodeCopy;
  storage:Pick<ConnectedStorage,"id"|"provider"|"label">;
}
export interface CustomMediaProjection {
  states:TrackedSeasonState[];
  copies:EpisodeCopy[];
  files:CustomProjectedFile[];
}
export const emptyCustomMediaProjection=():CustomMediaProjection=>({states:[],copies:[],files:[]});

/**
 * Translate only already-verified, matched external files into ephemeral catalog
 * rows. These are NOT persisted workflow/episode rows. One synthetic season ID
 * per physical file preserves individual sizes, filenames and subtitle directories,
 * even if multiple versions sit in different subdirectories of the same drive.
 */
export function projectCustomMedia(input:{
  snapshots:readonly CustomLibrarySnapshot[];
  storages:readonly ConnectedStorage[];
  accountId:string;
  storageId?:string|null;
  nativeStates?:readonly TrackedSeasonState[];
  target?:{tmdbId:number;type:MediaType;seasonNumber?:number};
}):CustomMediaProjection {
  const out=emptyCustomMediaProjection();
  const drives=new Map(input.storages.filter(d=>d.accountId===input.accountId&&d.status==="active"&&
    (d.provider==="pan115"||d.provider==="quark")&&(!input.storageId||input.storageId===d.id)).map(d=>[d.id,d]));
  const nativeTitles=new Map<string,MediaTitle>();
  for(const st of input.nativeStates??[]) {
    if(st.accountId!==input.accountId)continue;
    nativeTitles.set(customMediaTitleKey(st.title.type,st.title.tmdbId),st.title);
  }
  const seen=new Set<string>();
  for(const snapshot of input.snapshots) {
    const root=snapshot.root;
    if(root.accountId!==input.accountId)continue;
    const drive=drives.get(root.storageId);
    if(!drive)continue;
    const missing=new Set(snapshot.missingFileIds??[]);
    const resolutions=new Map((snapshot.resolutions??[]).map(r=>[r.fileId,r]));
    for(const original of snapshot.files) {
      if(missing.has(original.fileId))continue;
      const match=resolutions.get(original.fileId);
      if(match?.status!=="matched")continue;
      const file:CustomMediaFile={...original,seasonNumber:match.seasonNumber??original.seasonNumber,episodeNumber:match.episodeNumber??original.episodeNumber};
      const details=match.details;
      const title=nativeTitles.get(customMediaTitleKey(details.title.type,details.title.tmdbId))??details.title;
      if(input.target&&(title.tmdbId!==input.target.tmdbId||title.type!==input.target.type||
        (input.target.seasonNumber!==undefined&&(title.type==="movie"?1:file.seasonNumber)!==input.target.seasonNumber)))continue;
      if(!Number.isSafeInteger(title.tmdbId)||title.tmdbId<1||!file.fileId||!file.directoryId)continue;
      if((root.mediaType==="movie")!==(title.type==="movie"))continue;
      const seasonNumber=title.type==="movie"?1:file.seasonNumber;
      const episodeNumber=title.type==="movie"?1:file.episodeNumber;
      if(seasonNumber===null||episodeNumber===null||seasonNumber<0||episodeNumber<1)continue;
      const season=details.seasons.find(s=>s.seasonNumber===seasonNumber);
      if(title.type!=="movie"&&(!season||episodeNumber>season.totalEpisodes))continue;
      const key=JSON.stringify([drive.id,file.fileId]);
      if(seen.has(key))continue;
      seen.add(key);
      const id=PREFIX+createHash("sha256").update(JSON.stringify([input.accountId,drive.id,file.fileId])).digest("hex");
      const code=episodeCode(seasonNumber,episodeNumber);
      const state:TrackedSeasonState={
        accountId:input.accountId,connectedStorageId:drive.id,title,
        season:{id,mediaTitleId:title.id,seasonNumber,status:"completed",
          qualityPreference:file.quality??"",storageDirectoryId:file.directoryId,
          totalEpisodes:Math.max(episodeNumber,season?.totalEpisodes??1),
          latestAiredEpisode:Math.max(episodeNumber,season?.latestAiredEpisode??1),latestAiredSource:"metadata"},
        episodes:[{trackedSeasonId:id,episodeCode:code,airDate:null,title:code,airStatus:"aired",
          obtained:true,metadataStatus:"confirmed",verifiedFileIds:[file.fileId]}],
      };
      const label=[customMediaVersionLabel(file.name,file.quality),"自有媒体",file.name.slice(0,140)].filter(Boolean).join(" · ");
      const copy:EpisodeCopy={trackedSeasonId:id,episodeCode:code,storageId:drive.id,
        fileIds:[file.fileId],sizeBytes:file.sizeBytes,quality:label,runId:id,
        recordedAt:snapshot.scannedAt,fileStatus:"present"};
      out.states.push(state);
      out.copies.push(copy);
      out.files.push({root,file,state,copy,storage:{id:drive.id,provider:drive.provider,label:drive.label}});
    }
  }
  return out;
}

interface MissingInput {trackedSeasonId:string;episodeCode:string;storageId:string;fileId:string;verifiedAt:string}
export interface CustomEmbyCatalogSource {
  load(scope:{accountId:string;connectedStorageId:string|null},nativeStates:readonly TrackedSeasonState[],target?:{tmdbId:number;type:MediaType;seasonNumber?:number}):Promise<CustomMediaProjection>;
  markMissing(file:CustomProjectedFile):Promise<void>;
  artwork?():Promise<TrackedSeasonState|null>;
  local?:LocalMediaSource;
}

/**
 * Request-local adapter ONLY for the Virtual Emby HTTP route / settings summary.
 * Do not pass it to the AI agent, patrol, acquisition, backfill or task APIs.
 * The wrapped repository continues to handle native auth and watch progress.
 * Synthetic IDs are intercepted before any native missing-file mutation.
 */
export function withCustomMediaCatalog(native:WorkflowRepository,source:CustomEmbyCatalogSource):WorkflowRepository {
  const projected=new Map<string,CustomProjectedFile>();
  const readStates=async(scope?:ScopeArg,target?:{tmdbId:number;type:MediaType;seasonNumber?:number}):Promise<TrackedSeasonState[]>=>{
    const states=await (target?native.listTrackedSeasonStates(scope,target):native.listTrackedSeasonStates(scope));
    if(scope===undefined)return states;
    const resolved=normalizeScope(scope);
    if(!resolved.accountId||resolved.accountId==="acct_unauthenticated")return states;
    try {
      const extra=await (target?source.load(resolved,states,target):source.load(resolved,states));
      for(const f of extra.files)projected.set(f.state.season.id,f);
      return [...states,...extra.states];
    } catch {
      // Extension read failure must not take down the original Emby catalog.
      return states;
    }
  };
  const nativeCopies=async(ids:readonly string[]):Promise<EpisodeCopy[]>=>{
    if(!ids.length)return [];
    if(native.listEpisodeCopiesForSeasons)return native.listEpisodeCopiesForSeasons(ids);
    if(native.listEpisodeCopies)return (await Promise.all(ids.map(id=>native.listEpisodeCopies!(id)))).flat();
    return [];
  };
  const readCopies=async(ids:readonly string[]):Promise<EpisodeCopy[]>=>{
    const unique=[...new Set(ids)];
    const nativeRows=await nativeCopies(unique.filter(id=>!isCustomMediaProjectionId(id)));
    const customRows:EpisodeCopy[]=[];
    for(const id of unique) {
      const row=projected.get(id);
      if(row)customRows.push(row.copy);
    }
    return [...nativeRows,...customRows];
  };
  const markMissing=async(input:MissingInput):Promise<void>=>{
    if(isLocalMediaId(input.trackedSeasonId)){await markLocalMediaMissing(proxy,input);return;}
    if(isCustomMediaProjectionId(input.trackedSeasonId)) {
      const row=projected.get(input.trackedSeasonId);
      if(row&&row.storage.id===input.storageId&&row.file.fileId===input.fileId&&row.copy.episodeCode===input.episodeCode) {
        projected.delete(input.trackedSeasonId);
        await source.markMissing(row).catch(()=>undefined);
      }
      return;
    }
    if(native.markEpisodeCopyFileMissing)await native.markEpisodeCopyFileMissing(input);
    else await native.setEpisodeCopyFileStatus?.({trackedSeasonId:input.trackedSeasonId,
      episodeCode:input.episodeCode,storageId:input.storageId,fileStatus:"missing_on_drive",verifiedAt:input.verifiedAt});
  };
  const setStatus:NonNullable<WorkflowRepository["setEpisodeCopyFileStatus"]>=async(input)=>{
    if(isLocalMediaId(input.trackedSeasonId))return;
    if(isCustomMediaProjectionId(input.trackedSeasonId)) {
      const row=projected.get(input.trackedSeasonId);
      if(row&&input.fileStatus==="missing_on_drive")await markMissing({...input,fileId:row.file.fileId});
      return;
    }
    await native.setEpisodeCopyFileStatus?.(input);
  };
  const proxy:WorkflowRepository=new Proxy(native,{
    get(target,key) {
      if(key==="listTrackedSeasonStates")return readStates;
      if(key==="listEpisodeCopiesForSeasons")return readCopies;
      if(key==="listEpisodeCopies")return (id:string)=>readCopies([id]);
      if(key==="markEpisodeCopyFileMissing")return markMissing;
      if(key==="setEpisodeCopyFileStatus")return setStatus;
      if(key==="listAllTrackedSeasonStates"&&source.artwork)return async()=>{
        // This repository wrapper is scoped to one image request. The source
        // performs a targeted lookup for both native and independent titles.
        const extra=await source.artwork?.().catch(()=>null);
        return extra?[extra]:[];
      };
      const value=Reflect.get(target,key,target);
      return typeof value==="function"?value.bind(target):value;
    },
  });
  if(source.local)registerLocalMediaSource(proxy,source.local);
  return proxy;
}
