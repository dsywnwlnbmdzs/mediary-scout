import type { MediaType } from "../domain.js";
import type { CustomMediaFile } from "./scanner.js";
export interface CustomMediaMatchCandidate {
  tmdbId: number;
  mediaType: "movie" | "tv";
  title: string;
  originalTitle?: string;
  aliases?: string[];
  year?: number;
}
export type CustomMediaMatch =
  | { status: "matched"; tmdbId: number; mediaType: MediaType }
  | { status: "pending"; reason: "no_match" | "ambiguous" | "unverified_id" | "unknown_episode" };
function normalized(s: string): string {
  return s.normalize("NFKC").toLowerCase().replace(/[\p{P}\p{Z}\s]/gu, "");
}
function names(c:CustomMediaMatchCandidate):string[]{
  return [c.title,c.originalTitle??"",...(c.aliases??[])].filter(Boolean);
}
function result(ids:number[],type:MediaType):CustomMediaMatch {
  const unique=[...new Set(ids)];
  return unique.length===1&&unique[0]!==undefined?{status:"matched",tmdbId:unique[0],mediaType:type}:
    {status:"pending",reason:unique.length>1?"ambiguous":"no_match"};
}
/** Exact names first, then independently supplied bilingual names.
 * A year-qualified abbreviated subtitle is accepted only if unique. No
 * popularity/ranking heuristic, fuzzy edit distance or unverified IDs. */
export function matchCustomMediaFile(file: CustomMediaFile, type: MediaType, candidates: readonly CustomMediaMatchCandidate[]): CustomMediaMatch {
  if(file.ambiguousId)return {status:"pending",reason:"ambiguous"};
  if(type!=="movie"&&(file.episodeNumber===null||(file.seasonNumber===null&&!file.seasonFromMetadata))){
    return {status:"pending",reason:"unknown_episode"};
  }
  const kind=type==="movie"?"movie":"tv";
  const eligible=candidates.filter(c=>c.mediaType===kind&&Number.isSafeInteger(c.tmdbId)&&c.tmdbId>0);
  if(file.tmdbIdHint!==null){
    return eligible.some(c=>c.tmdbId===file.tmdbIdHint)?{status:"matched",tmdbId:file.tmdbIdHint,mediaType:type}:
      {status:"pending",reason:"unverified_id"};
  }
  const valid=eligible.filter(c=>file.yearHint===null||c.year===file.yearHint);
  const key=normalized(file.titleHint);
  const exact=valid.filter(c=>key&&names(c).some(n=>normalized(n)===key));
  if(exact.length)return result(exact.map(c=>c.tmdbId),type);
  const alternatives=new Set((file.titleAlternatives??[]).map(normalized).filter(Boolean));
  const bilingual=valid.filter(c=>names(c).some(n=>alternatives.has(normalized(n))));
  if(bilingual.length){
    // Prefer the candidate corroborated by both explicitly bilingual labels,
    // not popularity. Conflicting one-sided hits remain ambiguous.
    if(file.bilingualNames&&file.yearHint!==null){
      const pair=file.bilingualNames.map(normalized);
      const strong=bilingual.filter(c=>pair.every(key=>names(c).some(n=>normalized(n)===key)));
      if(strong.length===1)return result(strong.map(c=>c.tmdbId),type);
      // Duplicate TMDB results from translated searches can have complementary
      // titles; consolidate them in the resolver before invoking this matcher.
    }
    return result(bilingual.map(c=>c.tmdbId),type);
  }
  if(file.yearHint!==null){
    // e.g. "侏罗纪世界2" vs "侏罗纪世界2：失落王国". The delimiter
    // and exact year are required; a plain title prefix is not enough.
    const keys=new Set([key,...alternatives].filter(k=>k.length>=3));
    const abbreviated=valid.filter(c=>names(c).some(n=>{
      const split=n.normalize("NFKC").split(/[:：]/);
      return split.length>1&&keys.has(normalized(split[0]!));
    }));
    if(abbreviated.length)return result(abbreviated.map(c=>c.tmdbId),type);
  }
  return {status:"pending",reason:"no_match"};
}
