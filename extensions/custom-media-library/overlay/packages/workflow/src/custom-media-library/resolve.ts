import type { MediaTitle } from "../domain.js";
import type { CustomLibrarySnapshot, CustomMediaFile } from "./scanner.js";
import { matchCustomMediaFile, type CustomMediaMatchCandidate, type CustomMediaMatch } from "./matcher.js";

export interface CustomTitleDetails {
  title: MediaTitle;
  seasons: Array<{seasonNumber:number;totalEpisodes:number;latestAiredEpisode:number}>;
}
export interface CustomMetadataReader {
  search(query: string): Promise<CustomMediaMatchCandidate[]>;
  lookup(kind: "movie" | "tv", tmdbId: number, includeSpecials?: boolean): Promise<CustomTitleDetails>;
  /** Optional targeted movie search using explicit release year, localized
   * titles and TMDB aliases. Used only after the normal matcher fails. */
  searchMovieFallback?(queries:readonly string[],year:number):Promise<CustomMediaMatchCandidate[]>;
}
type PendingReason = Extract<CustomMediaMatch,{status:"pending"}>["reason"] |
  "metadata_unavailable" | "episode_not_in_metadata";
export type CustomMediaResolution =
  | {fileId:string;status:"matched";details:CustomTitleDetails;source?:"manual"|"nfo";seasonNumber?:number;episodeNumber?:number}
  | {fileId:string;status:"pending";reason:PendingReason};

function identityMatches(a:CustomMediaFile,b:CustomMediaFile):boolean {
  return a.fileId===b.fileId && a.path===b.path && a.titleHint===b.titleHint &&
    a.yearHint===b.yearHint && a.tmdbIdHint===b.tmdbIdHint &&
    a.seasonNumber===b.seasonNumber && a.episodeNumber===b.episodeNumber &&
    Boolean(a.seasonFromMetadata)===Boolean(b.seasonFromMetadata) && Boolean(a.ambiguousId)===Boolean(b.ambiguousId) &&
    JSON.stringify(a.titleAlternatives??[])===JSON.stringify(b.titleAlternatives??[]) &&
    JSON.stringify(a.bilingualNames??[])===JSON.stringify(b.bilingualNames??[]) && JSON.stringify(a.localNfo??null)===JSON.stringify(b.localNfo??null);
}

/** Merge only names from the same verified TMDB ID and namespace. */
export function mergeCustomMediaCandidates(candidates:readonly CustomMediaMatchCandidate[]):CustomMediaMatchCandidate[]{
  const map=new Map<string,CustomMediaMatchCandidate>();
  for(const c of candidates){
    const key=c.mediaType+":"+c.tmdbId;
    const prior=map.get(key);
    if(!prior){map.set(key,c);continue;}
    const aliases=[...new Set([prior.title,prior.originalTitle??"",...prior.aliases??[],c.title,c.originalTitle??"",...c.aliases??[]])].filter(Boolean);
    map.set(key,{...prior,aliases});
  }
  return [...map.values()];
}

/** Metadata lookup is sequential, memoized per title, and never invents IDs.
 * Reuse unchanged previously matched files to avoid re-querying thousands of titles
 * on every scan. Pending entries are retried; a temporary metadata outage does not
 * turn unchanged matched files into pending files. */
export async function resolveCustomLibrarySnapshot(input:{
  snapshot:CustomLibrarySnapshot;
  reader:CustomMetadataReader;
  prior?:CustomLibrarySnapshot|null;
  signal?:AbortSignal;
  onProgress?:(done:number,total:number)=>Promise<void>|void;
}):Promise<CustomLibrarySnapshot> {
  const {snapshot}=input;
  const kind=snapshot.root.mediaType==="movie"?"movie":"tv";
  const sameRoot=input.prior?.root.accountId===snapshot.root.accountId &&
    input.prior.root.storageId===snapshot.root.storageId &&
    input.prior.root.directoryId===snapshot.root.directoryId &&
    input.prior.root.mediaType===snapshot.root.mediaType;
  const oldFiles=new Map((sameRoot?input.prior?.files??[]:[]).map(f=>[f.fileId,f]));
  const oldResults=new Map((sameRoot?input.prior?.resolutions??[]:[]).map(r=>[r.fileId,r]));
  const searchMemo=new Map<string,Promise<CustomMediaMatchCandidate[]>>();
  const detailMemo=new Map<string,Promise<CustomTitleDetails>>();
  const fallbackMemo=new Map<string,Promise<CustomMediaMatchCandidate[]>>();
  const lookup=(id:number,includeSpecials=false)=>{
    const key=id+":"+includeSpecials;
    let pending=detailMemo.get(key);
    if(!pending) { pending=input.reader.lookup(kind,id,includeSpecials);detailMemo.set(key,pending); }
    return pending;
  };
  const result:CustomMediaResolution[]=[];
  for(const file of snapshot.files) {
    input.signal?.throwIfAborted();
    const old=oldFiles.get(file.fileId),oldResolution=oldResults.get(file.fileId);
    if(old && oldResolution?.status==="matched" && (oldResolution.source==="manual" || identityMatches(old,file))) {
      result.push(oldResolution);
    } else if(!file.ambiguousId&&kind==="movie"&&file.localNfo?.kind==="movie"&&file.localNfo.tmdbId&&file.tmdbIdHint===file.localNfo.tmdbId){
      const nfo=file.localNfo;
      result.push({fileId:file.fileId,status:"matched",source:"nfo",details:{title:{id:"tmdb_movie_"+nfo.tmdbId,tmdbId:nfo.tmdbId!,type:"movie",title:nfo.title,originalTitle:nfo.originalTitle??nfo.title,year:nfo.year??file.yearHint??0,aliases:[],...(nfo.plot?{overview:nfo.plot}:{})},seasons:[]}});
    } else if(file.ambiguousId) {
      result.push({fileId:file.fileId,status:"pending",reason:"ambiguous"});
    } else if(kind==="tv" && (file.episodeNumber===null || (file.seasonNumber===null&&!file.seasonFromMetadata))) {
      result.push({fileId:file.fileId,status:"pending",reason:"unknown_episode"});
    } else {
      try {
        let candidates:CustomMediaMatchCandidate[];
        if(file.tmdbIdHint!==null) {
          const verified=await lookup(file.tmdbIdHint,file.seasonNumber===0);
          candidates=[{tmdbId:verified.title.tmdbId,mediaType:verified.title.type==="movie"?"movie":"tv",
            title:verified.title.title,originalTitle:verified.title.originalTitle,year:verified.title.year}];
        } else {
          const queries=[...new Set([file.titleHint,...file.titleAlternatives??[]])].filter(Boolean);
          // Resolve the separate bilingual names too, to detect disagreement,
          // while memoizing across every video/version of the same title.
          candidates=[];
          for(const query of queries){
            input.signal?.throwIfAborted();
            let pending=searchMemo.get(query);
            if(!pending){pending=input.reader.search(query);searchMemo.set(query,pending);}
            candidates.push(...await pending);
          }
        }
        let match=matchCustomMediaFile(file,snapshot.root.mediaType,mergeCustomMediaCandidates(candidates));
        if(match.status==="pending"&&kind==="movie"&&file.tmdbIdHint===null&&file.yearHint!==null&&input.reader.searchMovieFallback){
          const queries=[...new Set([file.titleHint,...file.titleAlternatives??[]])].filter(Boolean);
          const key=JSON.stringify([file.yearHint,queries]);
          let pending=fallbackMemo.get(key);
          if(!pending){pending=input.reader.searchMovieFallback(queries,file.yearHint);fallbackMemo.set(key,pending);}
          const additional=await pending;
          match=matchCustomMediaFile(file,snapshot.root.mediaType,mergeCustomMediaCandidates([...candidates,...additional]));
        }
        if(match.status==="pending") {
          result.push({fileId:file.fileId,status:"pending",reason:match.reason});
        } else {
          const details=await lookup(match.tmdbId,file.seasonNumber===0);
          if(details.title.tmdbId!==match.tmdbId || (details.title.type==="movie"?"movie":"tv")!==kind) {
            result.push({fileId:file.fileId,status:"pending",reason:"unverified_id"});
          } else if(kind==="tv"){
            const regular=details.seasons.filter(s=>s.seasonNumber>0);
            const season=file.seasonFromMetadata&&file.seasonNumber===null&&regular.length===1
              ? regular[0]!.seasonNumber:file.seasonNumber;
            if(season===null||file.episodeNumber===null||!details.seasons.some(s=>s.seasonNumber===season&&file.episodeNumber!<=s.totalEpisodes)){
              result.push({fileId:file.fileId,status:"pending",reason:"episode_not_in_metadata"});
            }else{
              result.push({fileId:file.fileId,status:"matched",details,...(file.seasonFromMetadata?{seasonNumber:season,episodeNumber:file.episodeNumber}:{})});
            }
          } else {
            result.push({fileId:file.fileId,status:"matched",details});
          }
        }
      } catch {
        input.signal?.throwIfAborted();
        result.push({fileId:file.fileId,status:"pending",reason:"metadata_unavailable"});
      }
    }
    if(result.length%25===0 || result.length===snapshot.files.length) {
      await input.onProgress?.(result.length,snapshot.files.length);
    }
  }
  input.signal?.throwIfAborted();
  if(snapshot.resumed&&sameRoot&&input.prior) {
    // Cached branch listings are useful for discovering files, but they do not
    // establish absence at a single point in time. Retain old entries not seen
    // until the next wholly fresh complete scan. Missing flags are also retained.
    const observed=new Set(snapshot.files.map(f=>f.fileId));
    const carried=input.prior.files.filter(f=>!observed.has(f.fileId));
    for(const file of carried) {
      const old=oldResults.get(file.fileId);
      if(old)result.push(old);
    }
    return {...snapshot,files:[...snapshot.files,...carried].sort((a,b)=>a.path.localeCompare(b.path)),
      resolutions:result,...(input.prior.missingFileIds?.length?{missingFileIds:[...input.prior.missingFileIds]}:{})};
  }
  // An otherwise complete but suddenly empty inventory is particularly risky
  // (provider glitch, stale directory view). Require a separate fresh scan at
  // least five minutes later before clearing a previously populated category.
  if(!snapshot.resumed&&sameRoot&&input.prior?.files.length&&snapshot.files.length===0) {
    const since=input.prior.emptyObservedAt;
    const confirmed=since&&Date.parse(snapshot.scannedAt)-Date.parse(since)>=5*60*1000;
    if(!confirmed) {
      return {...input.prior,scannedAt:snapshot.scannedAt,emptyObservedAt:since??snapshot.scannedAt};
    }
  }
  return {...snapshot,resolutions:result};
}
