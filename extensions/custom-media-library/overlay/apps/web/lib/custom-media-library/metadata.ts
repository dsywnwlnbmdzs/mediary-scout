import "server-only";
import {createTmdbMetadataProvider,fetchTmdbList,prepareSeriesTarget,type CustomMediaMatchCandidate} from "@media-track/workflow";
type Accesses=Parameters<typeof fetchTmdbList>[0];
type Provider=ReturnType<typeof createTmdbMetadataProvider>;
function record(value:unknown):Record<string,unknown>{
  return value!==null&&typeof value==="object"&&!Array.isArray(value)?value as Record<string,unknown>:{};
}
function array(value:unknown):unknown[]{return Array.isArray(value)?value:[];}
function str(value:unknown):string{return typeof value==="string"?value.trim():"";}

/** The official acquisition path deliberately excludes specials. The
 * independent read-only library can include a verified season zero. */
export async function prepareCustomSeriesTarget(tmdbId:number,metadataProvider:Provider,includeSpecials=false){
  const target=await prepareSeriesTarget({tmdbId,qualityPreference:"4K",metadataProvider});
  if(!includeSpecials)return target;
  const details=await metadataProvider.getTvDetails(tmdbId);
  if(details.id!==tmdbId)throw Error("CUSTOM_MEDIA_TMDB_ID_MISMATCH");
  const specials=details.seasons?.find(s=>s.season_number===0);
  const count=specials?.episode_count??0;
  if(count>0)target.seasons=[{seasonNumber:0,totalEpisodes:count,latestAiredEpisode:count},...target.seasons];
  return target;
}

/** A bounded fallback uses real TMDB movie searches with the known release
 * year and alternative-title endpoint. It never chooses the first result,
 * changes the release year, or writes aliases into native task records. */
export function createCustomMovieFallback(accesses:Accesses){
  const aliasMemo=new Map<number,Promise<string[]>>();
  const searchMemo=new Map<string,Promise<CustomMediaMatchCandidate[]>>();
  const alias=(id:number)=>{
    let found=aliasMemo.get(id);
    if(!found){
      found=fetchTmdbList(accesses,"movie/"+id+"/alternative_titles").then(body=>
        [...new Set(array(record(body).titles).map(row=>str(record(row).title)).filter(Boolean))]);
      aliasMemo.set(id,found);
    }
    return found;
  };
  const search=(query:string,year:number,language:string)=>{
    const key=JSON.stringify([query,year,language]);
    let found=searchMemo.get(key);
    if(!found){
      found=fetchTmdbList(accesses,"search/movie",{query,year:String(year),language,include_adult:"false",page:"1"}).then(body=>
        array(record(body).results).slice(0,12).flatMap(row=>{
          const r=record(row),id=r.id,title=str(r.title),originalTitle=str(r.original_title),date=str(r.release_date);
          if(typeof id!=="number"||!Number.isSafeInteger(id)||id<1||!title||Number(date.slice(0,4))!==year)return [];
          return [{tmdbId:id,mediaType:"movie" as const,title,originalTitle,year}];
        }));
      searchMemo.set(key,found);
    }
    return found;
  };
  return async(queries:readonly string[],year:number):Promise<CustomMediaMatchCandidate[]>=>{
    const names=[...new Set(queries)].filter(q=>q.trim().length>0&&q.length<=160);
    const ordered=[...names.filter(q=>!/[\p{Script=Han}]/u.test(q)),...names.filter(q=>/[\p{Script=Han}]/u.test(q))].slice(0,6);
    const rows:CustomMediaMatchCandidate[]=[];
    let successes=0;
    for(const query of ordered){
      const locales=/\p{Script=Han}/u.test(query)?["zh-CN","zh-TW"]:["en-US"];
      for(const locale of locales){
        try{rows.push(...await search(query,year,locale));successes++;}catch{/* another localized query may work */}
      }
    }
    if(!successes&&ordered.length)throw Error("CUSTOM_MEDIA_TMDB_FALLBACK_UNAVAILABLE");
    const ids=[...new Set(rows.map(r=>r.tmdbId))];
    // If recall is too broad, don't enrich an arbitrary subset. Return
    // localized names and leave uncertain records for manual review.
    if(ids.length>16)return rows;
    for(const id of ids){
      const extra=await alias(id).catch(()=>[]);
      for(const row of rows)if(row.tmdbId===id)row.aliases=extra;
    }
    return rows;
  };
}
