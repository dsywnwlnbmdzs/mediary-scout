import type { MediaType } from "../domain.js";
import type { CustomMediaFile } from "./scanner.js";
export interface CustomMediaMatchCandidate {
  tmdbId: number;
  mediaType: "movie" | "tv";
  title: string;
  originalTitle?: string;
  year?: number;
}
export type CustomMediaMatch =
  | { status: "matched"; tmdbId: number; mediaType: MediaType }
  | { status: "pending"; reason: "no_match" | "ambiguous" | "unverified_id" | "unknown_episode" };
function normalized(s: string): string {
  return s.normalize("NFKC").toLowerCase().replace(/[\p{P}\p{Z}\s]/gu, "");
}
/** Exact matches only; caller must supply verified TMDB metadata candidates. */
export function matchCustomMediaFile(file: CustomMediaFile, type: MediaType, candidates: readonly CustomMediaMatchCandidate[]): CustomMediaMatch {
  if (type !== "movie" && (file.seasonNumber === null || file.episodeNumber === null)) {
    return { status: "pending", reason: "unknown_episode" };
  }
  const kind = type === "movie" ? "movie" : "tv";
  const eligible = candidates.filter(c => c.mediaType === kind && Number.isSafeInteger(c.tmdbId) && c.tmdbId > 0);
  if (file.tmdbIdHint !== null) {
    return eligible.some(c => c.tmdbId === file.tmdbIdHint)
      ? { status: "matched", tmdbId: file.tmdbIdHint, mediaType: type }
      : { status: "pending", reason: "unverified_id" };
  }
  const key = normalized(file.titleHint);
  const exact = eligible.filter(c => key && (normalized(c.title) === key ||
    (c.originalTitle && normalized(c.originalTitle) === key)) &&
    (file.yearHint === null || c.year === file.yearHint));
  const ids = [...new Set(exact.map(c => c.tmdbId))];
  if (ids.length === 1 && ids[0] !== undefined) return { status: "matched", tmdbId: ids[0], mediaType: type };
  return { status: "pending", reason: ids.length > 1 ? "ambiguous" : "no_match" };
}
