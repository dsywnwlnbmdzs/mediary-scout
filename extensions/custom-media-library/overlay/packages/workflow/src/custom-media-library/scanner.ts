import { createHash } from "node:crypto";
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
  /** A resumed inventory is not proof of absence. Preserve old missing candidates until a fresh scan. */
  resumed?: boolean;
  /** First verified empty observation; a second fresh observation confirms removal. */
  emptyObservedAt?: string;
}

const VIDEO = /\.(?:mkv|mp4|m4v|avi|mov|ts|m2ts|mts|mpg|mpeg|wmv|webm|flv|rmvb|vob|iso)$/i;
const EXTRA = /(?:^|[ ._\-\/])(?:sample|trailer|teaser|featurette|extras?|bonus)(?:[ ._\-\/]|$)|预告片|花絮|幕后/i;
const ACCOUNT_ROOTS = new Set(["", "0", "-11", "/"]);
const DEFAULT_LIMITS = { maxDepth: 24, maxDirectories: 10000, maxFiles: 100000 };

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
  const children=async(id:string)=>{
    if(!input.reader.listCustomMediaDirectory)return input.reader.listChildDirectories(id);
    const listing=await input.reader.listCustomMediaDirectory(id);
    verifyListing(listing);
    return listing.directories;
  };
  const parentId = exactChild(await children(input.accountRootId), rootName);
  if (native.has(parentId)) throw new Error("CUSTOM_MEDIA_NATIVE_DIRECTORY");
  const dirs = await children(parentId);
  const categories: ReadonlyArray<readonly [MediaType, string]> = [
    ["movie", "电影"], ["tv", "电视剧"], ["anime", "动漫"],
  ];
  const found=new Set<string>();
  return categories.map(([mediaType, name]) => {
    const directoryId = exactChild(dirs, name);
    if (native.has(directoryId) || directoryId === parentId) throw new Error("CUSTOM_MEDIA_NATIVE_DIRECTORY");
    if(found.has(directoryId))throw Error("CUSTOM_MEDIA_DUPLICATE_DIRECTORY");
    found.add(directoryId);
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

export interface CustomDirectoryListing {
  files:PackageTreeFile[];
  directories:Array<{id:string;name:string}>;
}
export interface CustomDirectoryCheckpoint {
  directoryId:string;
  parents:string[];
  listing:CustomDirectoryListing;
}
export interface CustomDirectoryCheckpointSink {
  /** Resume only a matching, bounded-age inventory; do not treat cache as current cloud evidence. */
  open(fingerprint:string):Promise<CustomDirectoryCheckpoint[]>;
  save(entry:CustomDirectoryCheckpoint):Promise<void>;
  clear():Promise<void>;
}
function validName(name:string):boolean {
  return Boolean(name && name!=="." && name!==".." && !name.includes("/") && !name.includes("\\"));
}
function verifyListing(listing:CustomDirectoryListing):void {
  const seen=new Set<string>();
  for(const child of listing.directories) {
    checkId(child.id);
    if(!validName(child.name)||seen.has(child.id))throw Error("CUSTOM_MEDIA_INVALID_DIRECTORY_ENTRY");
    seen.add(child.id);
  }
  for(const file of listing.files) {
    if(!file.providerFileId||!validName(file.path)||seen.has(file.providerFileId)||!Number.isFinite(file.sizeBytes)||file.sizeBytes<0) {
      throw Error("CUSTOM_MEDIA_INVALID_FILE_ENTRY");
    }
    seen.add(file.providerFileId);
  }
}
function listingFingerprint(listing:CustomDirectoryListing):string {
  const files=listing.files.map(f=>JSON.stringify([f.providerFileId,f.path,f.sizeBytes])).sort();
  const dirs=listing.directories.map(d=>JSON.stringify([d.id,d.name])).sort();
  return createHash("sha256").update(JSON.stringify([files,dirs])).digest("hex");
}

/** Bounded, resumable, read-only traversal. Checkpoints are private working data,
 * not the playable index. A failed category never replaces a published snapshot.
 * On resume, refresh the category root first and reuse only same-path directory
 * records from the same scan generation. Recheck the root before publication. */
export async function scanCustomLibrary(input:{
  reader:CustomMediaReader;
  root:CustomLibraryRoot;
  nativeDirectoryIds:readonly string[];
  limits?:Partial<typeof DEFAULT_LIMITS>;
  signal?:AbortSignal;
  now?:()=>Date;
  checkpoint?:CustomDirectoryCheckpointSink;
  bindingIdentity?:string;
  onProgress?:(progress:{doneDirectories:number;discoveredDirectories:number;files:number;reusedDirectories:number})=>Promise<void>|void;
}):Promise<CustomLibrarySnapshot> {
  const limits={...DEFAULT_LIMITS,...input.limits};
  for(const n of Object.values(limits))if(!Number.isSafeInteger(n)||n<1)throw Error("CUSTOM_MEDIA_INVALID_LIMIT");
  const native=new Set(input.nativeDirectoryIds);
  const seenDirs=new Set<string>();
  const seenFiles=new Set<string>();
  const files=new Map<string,CustomMediaFile>();
  let discovered=1,reused=0;
  const checkDir=(id:string)=>{
    checkId(id);
    if(native.has(id))throw Error("CUSTOM_MEDIA_NATIVE_DIRECTORY");
    if(seenDirs.has(id))throw Error("CUSTOM_MEDIA_DUPLICATE_DIRECTORY");
  };
  const read=async(id:string):Promise<CustomDirectoryListing>=>{
    input.signal?.throwIfAborted();
    const listing=input.reader.listCustomMediaDirectory?await input.reader.listCustomMediaDirectory(id):{
      files:await input.reader.listTree({directoryId:id,maxDepth:1}),
      directories:await input.reader.listChildDirectories(id),
    };
    verifyListing(listing);
    return listing;
  };
  checkDir(input.root.directoryId);
  const rootListing=await read(input.root.directoryId);
  const rootHash=listingFingerprint(rootListing);
  const fingerprint=createHash("sha256").update(JSON.stringify([
    1,input.root.accountId,input.root.storageId,input.root.directoryId,input.root.mediaType,input.root.name,
    input.bindingIdentity??"",[...native].sort(),rootHash,
  ])).digest("hex");
  const cache=new Map((await input.checkpoint?.open(fingerprint)??[]).map(row=>[row.directoryId,row]));
  const stack:Array<{id:string;parents:string[];listing?:CustomDirectoryListing}>=[
    {id:input.root.directoryId,parents:[],listing:rootListing},
  ];
  let lastReport=0;
  while(stack.length) {
    input.signal?.throwIfAborted();
    const node=stack.pop()!;
    checkDir(node.id);
    if(node.parents.length>=limits.maxDepth||seenDirs.size>=limits.maxDirectories)throw Error("CUSTOM_MEDIA_SCAN_LIMIT");
    seenDirs.add(node.id);
    const prior=cache.get(node.id);
    const samePath=prior&&JSON.stringify(prior.parents)===JSON.stringify(node.parents);
    const useCached=!node.listing&&samePath;
    const listing=node.listing??(useCached?prior!.listing:await read(node.id));
    verifyListing(listing);
    if(useCached)reused++;
    for(const file of listing.files) {
      if(seenFiles.has(file.providerFileId))throw Error("CUSTOM_MEDIA_DUPLICATE_FILE");
      seenFiles.add(file.providerFileId);
      const item=parseCustomMediaFile({mediaType:input.root.mediaType,relativeDirectory:node.parents,directoryId:node.id,file});
      if(!item)continue;
      if(files.size>=limits.maxFiles)throw Error("CUSTOM_MEDIA_SCAN_LIMIT");
      files.set(item.fileId,item);
    }
    for(const child of listing.directories) {
      checkDir(child.id);
      if(discovered>=limits.maxDirectories)throw Error("CUSTOM_MEDIA_SCAN_LIMIT");
      discovered++;
      stack.push({id:child.id,parents:[...node.parents,child.name]});
    }
    // Never cache the category root: it is the membership fence for every resume.
    if(input.checkpoint&&!node.listing&&!useCached) {
      await input.checkpoint.save({directoryId:node.id,parents:node.parents,listing});
    }
    const now=Date.now();
    if(input.onProgress&&(seenDirs.size===1||stack.length===0||now-lastReport>=3000)) {
      lastReport=now;
      await input.onProgress({doneDirectories:seenDirs.size,discoveredDirectories:discovered,files:files.size,reusedDirectories:reused});
    }
  }
  input.signal?.throwIfAborted();
  if(input.checkpoint&&listingFingerprint(await read(input.root.directoryId))!==rootHash) {
    await input.checkpoint.clear();
    throw Error("CUSTOM_MEDIA_ROOT_CHANGED_DURING_SCAN");
  }
  input.signal?.throwIfAborted();
  return {root:input.root,scannedAt:(input.now??(()=>new Date()))().toISOString(),directories:seenDirs.size,
    files:[...files.values()].sort((a,b)=>a.path.localeCompare(b.path)),...(reused>0?{resumed:true}:{})};
}
