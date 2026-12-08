import type { MediaType, PackageTreeFile } from "../domain.js";
import type { StorageExecutor } from "../ports.js";
import type { CustomMediaResolution } from "./resolve.js";

export type CustomMediaReader = Pick<StorageExecutor, "listChildDirectories" | "listTree" | "listCustomMediaDirectory">;
export interface CustomLibraryRoot {
  accountId: string;
  storageId: string;
  directoryId: string;
  mediaType: MediaType;
  name: string;
}
export interface CustomMediaFile {
  fileId: string;
  directoryId: string;
  path: string;
  name: string;
  sizeBytes: number;
  titleHint: string;
  yearHint: number | null;
  tmdbIdHint: number | null;
  seasonNumber: number | null;
  episodeNumber: number | null;
  quality: string | null;
}
export interface CustomLibrarySnapshot {
  root: CustomLibraryRoot;
  scannedAt: string;
  directories: number;
  files: CustomMediaFile[];
  resolutions?: CustomMediaResolution[];
  missingFileIds?: string[];
}

const VIDEO = /\.(?:mkv|mp4|m4v|avi|mov|ts|m2ts|mts|mpg|mpeg|wmv|webm|flv|rmvb|vob|iso)$/i;
const EXTRA = /(?:^|[ ._\-\/])(?:sample|trailer|teaser|featurette|extras?|bonus)(?:[ ._\-\/]|$)|预告片|花絮|幕后/i;
const ACCOUNT_ROOTS = new Set(["", "0", "-11", "/"]);
const DEFAULT_LIMITS = { maxDepth: 16, maxDirectories: 1500, maxFiles: 100000 };

function checkId(id: string): void {
  if (ACCOUNT_ROOTS.has(id.trim())) throw new Error("CUSTOM_MEDIA_UNSAFE_DIRECTORY");
}
function exactChild(children: readonly { id: string; name: string }[], name: string): string {
  const matches = children.filter((d) => d.name === name);
  if (matches.length !== 1 || !matches[0]) throw new Error("CUSTOM_MEDIA_DIRECTORY_NOT_UNIQUE: " + name);
  checkId(matches[0].id);
  return matches[0].id;
}

/** Discover the user's existing categories; never create or modify a folder. */
export async function discoverCustomLibraryRoots(input: {
  reader: CustomMediaReader;
  accountId: string;
  storageId: string;
  accountRootId: string;
  nativeDirectoryIds: readonly string[];
  rootName?: string;
}): Promise<CustomLibraryRoot[]> {
  const rootName = input.rootName ?? "我的媒体库";
  if (!rootName.trim() || rootName.includes("/")) throw new Error("CUSTOM_MEDIA_INVALID_ROOT_NAME");
  const native = new Set(input.nativeDirectoryIds);
  const parentId = exactChild(await input.reader.listChildDirectories(input.accountRootId), rootName);
  if (native.has(parentId)) throw new Error("CUSTOM_MEDIA_NATIVE_DIRECTORY");
  const dirs = await input.reader.listChildDirectories(parentId);
  const categories: ReadonlyArray<readonly [MediaType, string]> = [
    ["movie", "电影"], ["tv", "电视剧"], ["anime", "动漫"],
  ];
  return categories.map(([mediaType, name]) => {
    const directoryId = exactChild(dirs, name);
    if (native.has(directoryId) || directoryId === parentId) throw new Error("CUSTOM_MEDIA_NATIVE_DIRECTORY");
    return { accountId: input.accountId, storageId: input.storageId, directoryId, mediaType, name: rootName + "/" + name };
  });
}

function titleHints(source: string) {
  const tmdb = /\{tmdb-(\d+)\}/i.exec(source);
  const year = /(?:^|[ ._(（\[])(19\d{2}|20\d{2})(?=$|[ ._)）\]])/.exec(source);
  let title = source.replace(VIDEO, "").replace(/\{tmdb-\d+\}/ig, "").trim();
  if (year?.index !== undefined) {
    const cut = source.slice(0, year.index).replace(/[\s._(（\[]+$/, "");
    if (cut) title = cut;
  }
  title = title.split(/(?:[ ._\-]+)(?:S\d{1,2}E\d{1,4}|(?:2160|1080|720)p|4k|remux|bluray|web[- .]?dl)(?:[ ._\-]|$)/i)[0]?.trim() || title;
  return {
    titleHint: title.replace(/[._]+/g, " ").trim(),
    yearHint: year ? Number(year[1]) : null,
    tmdbIdHint: tmdb && Number.isSafeInteger(Number(tmdb[1])) && Number(tmdb[1]) > 0 ? Number(tmdb[1]) : null,
  };
}

export function parseCustomMediaFile(input: {
  mediaType: MediaType;
  relativeDirectory: string[];
  directoryId: string;
  file: PackageTreeFile;
}): CustomMediaFile | null {
  const name = input.file.path;
  if (!VIDEO.test(name) || EXTRA.test([...input.relativeDirectory, name].join("/"))) return null;
  if (!input.file.providerFileId || !Number.isFinite(input.file.sizeBytes) || input.file.sizeBytes <= 0) return null;
  const path = [...input.relativeDirectory, name].join("/");
  const hints = titleHints(input.relativeDirectory[0] ?? name);
  const quality = /\b(2160p|1080p|720p|4k|8k)\b/i.exec(name)?.[1]?.toUpperCase() ?? null;
  let seasonNumber: number | null = null, episodeNumber: number | null = null;
  if (input.mediaType === "movie") {
    seasonNumber = 1;
    episodeNumber = 1;
  } else {
    const multi = /S\d{1,2}E\d{1,4}(?:[ ._-]*E\d{1,4}(?!\d)|[ ._]*[-~][ ._]*\d{1,4}(?![\dA-Za-z]))/i.test(name) ||
      /S\d{1,2}E\d{1,4}.*S\d{1,2}E\d{1,4}/i.test(name);
    if (!multi) {
      const explicit = /S(\d{1,2})E(\d{1,4})(?!\d)/i.exec(name);
      const seasonFolder = input.relativeDirectory.slice(1).map((d) =>
        /^(?:Season[ ._-]*|S)(\d{1,2})$/i.exec(d) ?? /^第\s*(\d{1,2})\s*季$/.exec(d)).find(Boolean);
      if (explicit) {
        seasonNumber = Number(explicit[1]);
        episodeNumber = Number(explicit[2]);
        if (seasonFolder && Number(seasonFolder[1]) !== seasonNumber) {
          seasonNumber = null;
          episodeNumber = null;
        }
      } else if (seasonFolder) {
        const ep = /(?:^|[ ._-])E(?:P)?(\d{1,4})(?!\d)/i.exec(name) ??
          /第\s*(\d{1,4})\s*集/.exec(name) ?? /^(\d{1,4})(?:\.[^.]+)$/.exec(name);
        if (ep) {
          seasonNumber = Number(seasonFolder[1]);
          episodeNumber = Number(ep[1]);
        }
      }
    }
    if (seasonNumber === null || episodeNumber === null || episodeNumber < 1) {
      seasonNumber = null;
      episodeNumber = null;
    }
  }
  return { ...hints, path, name, fileId: input.file.providerFileId, directoryId: input.directoryId,
    sizeBytes: input.file.sizeBytes, seasonNumber, episodeNumber, quality };
}

/** Bounded read-only traversal. Incomplete results are never returned as a snapshot. */
export async function scanCustomLibrary(input: {
  reader: CustomMediaReader;
  root: CustomLibraryRoot;
  nativeDirectoryIds: readonly string[];
  limits?: Partial<typeof DEFAULT_LIMITS>;
  signal?: AbortSignal;
  now?: () => Date;
}): Promise<CustomLibrarySnapshot> {
  const limits = { ...DEFAULT_LIMITS, ...input.limits };
  for (const n of Object.values(limits)) {
    if (!Number.isSafeInteger(n) || n < 1) throw new Error("CUSTOM_MEDIA_INVALID_LIMIT");
  }
  const native = new Set(input.nativeDirectoryIds);
  const seenDirs = new Set<string>();
  const files = new Map<string, CustomMediaFile>();
  const walk = async (directoryId: string, parents: string[]): Promise<void> => {
    input.signal?.throwIfAborted();
    checkId(directoryId);
    if (native.has(directoryId)) throw new Error("CUSTOM_MEDIA_NATIVE_DIRECTORY");
    if (seenDirs.has(directoryId)) throw new Error("CUSTOM_MEDIA_DUPLICATE_DIRECTORY");
    if (parents.length >= limits.maxDepth || seenDirs.size >= limits.maxDirectories) throw new Error("CUSTOM_MEDIA_SCAN_LIMIT");
    seenDirs.add(directoryId);
    const listing = input.reader.listCustomMediaDirectory ? await input.reader.listCustomMediaDirectory(directoryId) : {
      files: await input.reader.listTree({ directoryId, maxDepth: 1 }), directories: await input.reader.listChildDirectories(directoryId),
    };
    for (const file of listing.files) {
      input.signal?.throwIfAborted();
      if (file.path.includes("/") || file.path.includes("\\")) throw new Error("CUSTOM_MEDIA_NON_SHALLOW_LISTING");
      const item = parseCustomMediaFile({ mediaType: input.root.mediaType, relativeDirectory: parents, directoryId, file });
      if (!item) continue;
      if (files.has(item.fileId)) throw new Error("CUSTOM_MEDIA_DUPLICATE_FILE");
      if (files.size >= limits.maxFiles) throw new Error("CUSTOM_MEDIA_SCAN_LIMIT");
      files.set(item.fileId, item);
    }
    for (const child of listing.directories) {
      if (!child.name || child.name === "." || child.name === ".." || child.name.includes("/") || child.name.includes("\\")) {
        throw new Error("CUSTOM_MEDIA_INVALID_DIRECTORY_NAME");
      }
      await walk(child.id, [...parents, child.name]);
    }
  };
  await walk(input.root.directoryId, []);
  input.signal?.throwIfAborted();
  return { root: input.root, scannedAt: (input.now ?? (() => new Date()))().toISOString(),
    directories: seenDirs.size, files: [...files.values()].sort((a, b) => a.path.localeCompare(b.path)) };
}
