import "server-only";
import { customMediaTitleKey, type CustomProjectedFile, type MediaTitle, type MediaType } from "@media-track/workflow";
import {getActiveWorkspaceScope,getWorkflowRepository} from "../workflow-runtime";
import {getCustomMediaProjection} from "./service";
export interface CustomMediaDetail {
  title:MediaTitle;
  files:CustomProjectedFile[];
  hasNative:boolean;
}
export async function getCustomMediaDetail(tmdbId:number,storageId?:string,typeHint?:MediaType):Promise<CustomMediaDetail|null> {
  if(!process.env.MEDIA_TRACK_POSTGRES_URL || !Number.isSafeInteger(tmdbId)||tmdbId<1)return null;
  const scope=await getActiveWorkspaceScope(storageId);
  const native=await getWorkflowRepository().listTrackedSeasonStates(scope);
  const projection=await getCustomMediaProjection(scope,native);
  const selected=projection.files.filter(f=>f.state.title.tmdbId===tmdbId&&
    (typeHint===undefined||(typeHint==="movie")===(f.state.title.type==="movie")));
  if(!selected.length)return null;
  const first=selected[0]!;
  const key=customMediaTitleKey(first.state.title.type,tmdbId);
  const files=selected.filter(f=>customMediaTitleKey(f.state.title.type,tmdbId)===key)
    .sort((a,b)=>(a.file.seasonNumber??1)-(b.file.seasonNumber??1)||
      (a.file.episodeNumber??1)-(b.file.episodeNumber??1)||a.storage.provider.localeCompare(b.storage.provider)||
      b.file.sizeBytes-a.file.sizeBytes);
  return {title:first.state.title,files,hasNative:native.some(s=>customMediaTitleKey(s.title.type,s.title.tmdbId)===key)};
}
