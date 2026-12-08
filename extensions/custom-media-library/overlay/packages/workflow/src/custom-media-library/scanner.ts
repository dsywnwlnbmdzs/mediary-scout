import { createHash } from "node:crypto";
import type { MediaType, PackageTreeFile } from "../domain.js";
import type { StorageExecutor } from "../ports.js";
import type { CustomMediaResolution } from "./resolve.js";
import {applyLocalNfo,parseLocalNfo,type LocalNfo} from "./nfo.js";

export type CustomMediaReader = Pick<StorageExecutor, "listChildDirectories" | "listTree" | "listCustomMediaDirectory">&{readSmallFile?(file:PackageTreeFile):Promise<string|null>};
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
  localNfo?:LocalNfo;
  imdbIdHint?:string;
  titleAlternatives?: string[];
  /** Independently recognizable bilingual labels, not release aliases. */
  bilingualNames?: [string,string];
  ambiguousId?: boolean;
  /** An explicitly numbered episode without a reliable season; resolve only against a sole regular season. */
  seasonFromMetadata?: boolean;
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

// Common Emby / media-organizer markers, including a legacy mismatched closing
// bracket. Do not accept naked numbers as IDs or choose between conflicting IDs.
const TMDB_TAG = /[\{\[\(]\s*tmdb(?:[\s_-]*id)?\s*[-_: =]\s*(\d+)\s*[\}\]\)]/gi;
const COLLECTION = /(?:[(（\[]\s*(?:系列|合集|套装|合辑|全集|collection|box[ -]?set)\s*[)）\]]|(?:系列|合集|套装|合辑|collection|box[ -]?set)\s*$)/i;
const GENERIC_DIR = /^(?:19\d{2}|20\d{2}|电影|电视剧|动漫|国产|欧美|日韩|华语|高清|原盘|4k|8k|1080p|2160p|remux|bluray|blu-ray|bdmv|uhd|disc[ ._-]*\d+|cd[ ._-]*\d+)$/i;
function tmdbIds(source:string):number[] {
  return [...new Set([...source.normalize("NFKC").matchAll(TMDB_TAG)]
    .map(m=>Number(m[1])).filter(n=>Number.isSafeInteger(n)&&n>0))];
}
function isGrouping(name:string):boolean {
  return COLLECTION.test(name)||GENERIC_DIR.test(name.normalize("NFKC").trim());
}
function cleanTitle(value:string):string {
  return value.replace(/[._]+/g," ").replace(/\s+/g," ").replace(/^[\s._-]+|[\s._-]+$/g,"").trim();
}
function splitBilingualTitle(title:string):[string,string]|undefined {
  // The first part may contain a Latin prefix (X战警), digits, punctuation,
  // or parenthesized part markers. A boundary is valid only if one side
  // has Han characters and the other side is a Latin title.
  const han=/\p{Script=Han}/u;
  const latin=/^[A-Za-z0-9][A-Za-z0-9\s\p{P}&+]*$/u;
  for(const boundary of title.matchAll(/[\s:]+/g)){
    const i=boundary.index;
    const left=cleanTitle(title.slice(0,i)),right=cleanTitle(title.slice(i+boundary[0].length));
    if(han.test(left)&&!han.test(right)&&/[A-Za-z]/.test(right)&&latin.test(right))return [left,right];
    if(han.test(right)&&!han.test(left)&&/[A-Za-z]/.test(left)&&latin.test(left))return [right,left];
  }
  return undefined;
}
function collectionAliases(value:string):string[]{
  const out:string[]=[];
  // Strip a directory ordering prefix only within an explicitly named
  // collection. Never treat a four-digit title as an ordering prefix.
  const unnumbered=value.replace(/^\d{1,2}[ ._-]+(?=[A-Za-z\p{Script=Han}])/u,"");
  if(unnumbered!==value)out.push(unnumbered);
  // A locally added sequel ordinal between Han title and subtitle is not
  // necessarily part of TMDB's title. Keep the original too; year is required.
  const sequel=value.replace(/(\p{Script=Han})\s*\d{1,2}(?=\s*[:：])/gu,"$1");
  if(sequel!==value)out.push(sequel);
  return out;
}
function titleHints(source:string) {
  const ids=tmdbIds(source);
  const text=source.normalize("NFKC").replace(VIDEO,"").replace(TMDB_TAG,"").trim();
  // Parenthesized/bracketed release year has priority. A bare year at
  // position zero can be a title (2012, 1917, 2001...), never a release year.
  const plausible=(n:number)=>n>=1880&&n<=new Date().getUTCFullYear()+2;
  const bracketed=[...text.matchAll(/[\(\[]((?:18|19|20)\d{2})[\)\]]/g)]
    .find(m=>(m.index??0)>0&&Boolean(cleanTitle(text.slice(0,m.index)))&&plausible(Number(m[1])));
  const bare=[...text.matchAll(/(?:^|[ ._-])((?:18|19|20)\d{2})(?=$|[ ._\-()[\]])/g)]
    .find(m=>(m.index??0)>0&&Boolean(cleanTitle(text.slice(0,m.index)))&&plausible(Number(m[1])));
  const year=bracketed??bare;
  let title=year?text.slice(0,year.index):text;
  title=title.split(/(?:[ ._\-]+)(?:S\d{1,2}E\d{1,4}|(?:2160|1080|720)p|4k|8k|remux|bluray|blu-ray|web[- .]?dl|uhd)(?=[ ._\-]|$)/i)[0]??title;
  title=cleanTitle(title.replace(/\s*[\[\{][^\]\}]*[\]\}]\s*$/g,""));
  // Release annotations can appear inside a bilingual title, not just after
  // the year. Remove bracketed technical annotations without dropping sequel
  // numbers or parenthesized title parts such as (上)/(下).
  title=cleanTitle(title.replace(/\[[^\]]*\]/g," ").replace(/[\[\]]/g," "));
  const bilingual=splitBilingualTitle(title);
  const alternatives=bilingual?[...new Set(bilingual)]:[];
  return {
    titleHint:title||cleanTitle(text),
    yearHint:year?Number(year[1]):null,
    tmdbIdHint:ids.length===1?ids[0]!:null,
    ...(alternatives.length?{titleAlternatives:alternatives}:{}),
    ...(bilingual?{bilingualNames:bilingual}:{}),
    ...(ids.length>1?{ambiguousId:true}:{}),
  };
}
function seasonInFolder(folder:string):number|null {
  const match=/^(?:Season[ ._-]*|S)(\d{1,2})(?=$|[ ._(-])/i.exec(folder.normalize("NFKC")) ??
    /^第\s*(\d{1,2})\s*季/.exec(folder);
  return match?Number(match[1]):null;
}

export function parseCustomMediaFile(input: {
  mediaType: MediaType;
  relativeDirectory: string[];
  directoryId: string;
  file: PackageTreeFile;
}): CustomMediaFile | null {
  const name=input.file.path;
  const dirs=input.relativeDirectory;
  if(!VIDEO.test(name)||EXTRA.test([...dirs,name].join("/")))return null;
  if(!input.file.providerFileId||!Number.isFinite(input.file.sizeBytes)||input.file.sizeBytes<=0)return null;
  const path=[...dirs,name].join("/");
  const quality=/\b(2160p|1080p|720p|4k|8k)\b/i.exec(name)?.[1]?.toUpperCase()??null;
  let identityIndex=dirs.findIndex(d=>!isGrouping(d));
  let seasonNumber:number|null=null,episodeNumber:number|null=null,seasonFromMetadata=false;
  let hints=titleHints(identityIndex>=0?dirs[identityIndex]!:name);
  const fileHints=titleHints(name);
  if(input.mediaType==="movie"){
    // A collection or year/category directory is not a movie. Use the next
    // real movie folder, or the individual filename for flat collections.
    const eligible=dirs.map((d,i)=>({d,i})).filter(({d})=>!isGrouping(d));
    const marked=eligible.filter(({d})=>tmdbIds(d).length>0);
    if(marked.length)identityIndex=marked.at(-1)!.i;
    else if(eligible.length)identityIndex=eligible[0]!.i;
    else identityIndex=-1;
    hints=titleHints(identityIndex>=0?dirs[identityIndex]!:name);
    if(fileHints.ambiguousId||(fileHints.tmdbIdHint!==null&&hints.tmdbIdHint!==null&&fileHints.tmdbIdHint!==hints.tmdbIdHint)){
      hints={...hints,tmdbIdHint:null,ambiguousId:true};
    }else if(fileHints.tmdbIdHint!==null){
      hints={...fileHints};
    }
    if(hints.tmdbIdHint===null&&!hints.ambiguousId){
      const alternatives=new Set(hints.titleAlternatives??[]);
      const inCollection=dirs.some(d=>COLLECTION.test(d));
      if(inCollection&&hints.yearHint!==null){
        for(const title of [hints.titleHint,...alternatives])for(const alias of collectionAliases(title))alternatives.add(alias);
      }
      // A release filename may carry a clearer original title than its
      // parent. Use it only with corroborating release year or exact name.
      if(identityIndex>=0&&hints.yearHint!==null&&fileHints.yearHint===hints.yearHint){
        for(const title of [fileHints.titleHint,...fileHints.titleAlternatives??[]]){
          if(title&&title!==hints.titleHint&&!GENERIC_DIR.test(title))alternatives.add(title);
          if(inCollection)for(const alias of collectionAliases(title))alternatives.add(alias);
        }
      }
      if(alternatives.size)hints={...hints,titleAlternatives:[...alternatives].slice(0,12)};
    }
    seasonNumber=1;episodeNumber=1;
  }else{
    // A nested explicit, different TMDB ID denotes a distinct series, not
    // merely a season of the ancestor. Verify its own episode metadata.
    const marked=dirs.map((d,i)=>({d,i,ids:tmdbIds(d)})).filter(({ids})=>ids.length>0);
    const inner=marked.at(-1);
    const outer=marked[0];
    const nestedIndependent=Boolean(inner&&outer&&inner.i>outer.i&&inner.ids.length===1&&outer.ids.length===1&&inner.ids[0]!==outer.ids[0]);
    if(inner){identityIndex=inner.i;hints=titleHints(inner.d);}
    if(fileHints.ambiguousId||(fileHints.tmdbIdHint!==null&&hints.tmdbIdHint!==null&&fileHints.tmdbIdHint!==hints.tmdbIdHint)){
      hints={...hints,tmdbIdHint:null,ambiguousId:true};
    }else if(fileHints.tmdbIdHint!==null&&hints.tmdbIdHint===null){
      hints={...hints,tmdbIdHint:fileHints.tmdbIdHint};
    }
    const multi=/S\d{1,2}E\d{1,4}(?:[ ._-]*E\d{1,4}(?!\d)|[ ._]*[-~][ ._]*\d{1,4}(?![\dA-Za-z]))/i.test(name)||
      /S\d{1,2}E\d{1,4}.*S\d{1,2}E\d{1,4}/i.test(name)||
      /(?:^|[ ._-])EP?\d{1,4}(?:[ ._-]*EP?\d{1,4}|[-~]\d{1,4}(?![\dA-Za-z]))/i.test(name);
    const compound=/(?:S\d{1,2}[ ._-]*E(?:P)?\d{1,4}|\d{1,2}x\d{1,4})(?:[ ._-]*E(?:P)?\d{1,4}|[ ._]*[-~][ ._]*\d{1,4}(?![\da-z]))/i.test(name)||
      /(?:S\d{1,2}[ ._-]*E(?:P)?\d{1,4}|\d{1,2}x\d{1,4}).*(?:S\d{1,2}[ ._-]*E(?:P)?\d{1,4}|\d{1,2}x\d{1,4})/i.test(name);
    if(!multi&&!compound){
      const explicit=/(?:^|[^a-z0-9])S(\d{1,2})[ ._-]*E(?:P)?(\d{1,4})(?!\d)/i.exec(name)??
        /(?:^|[^a-z0-9])(\d{1,2})x(\d{1,4})(?![\da-z])/i.exec(name)??
        /(?:^|[^a-z0-9])Season[ ._-]*(\d{1,2})[ ._-]+Episode[ ._-]*(\d{1,4})(?!\d)/i.exec(name);
      const seasonFolder=dirs.slice(identityIndex+1).map(seasonInFolder).find(n=>n!==null)??null;
      if(explicit){
        seasonNumber=Number(explicit[1]);episodeNumber=Number(explicit[2]);
        if(seasonFolder!==null&&seasonFolder!==seasonNumber){seasonNumber=null;episodeNumber=null;}
      }else{
        const ep=/(?:^|[ ._-])E(?:P)?(\d{1,4})(?!\d)/i.exec(name)??/第\s*(\d{1,4})\s*集/.exec(name)??/^(\d{1,4})(?:\.[^.]+)$/.exec(name);
        if(ep&&seasonFolder!==null){seasonNumber=seasonFolder;episodeNumber=Number(ep[1]);}
        else if(ep&&(nestedIndependent||(identityIndex>=0&&(hints.tmdbIdHint!==null||hints.yearHint!==null)&&!/^\d{1,4}\.[^.]+$/.test(name)))){
          // A continuous EP number is usable without an explicit season only
          // if the identified show has exactly one regular TMDB season.
          episodeNumber=Number(ep[1]);seasonFromMetadata=true;
        }
      }
    }
    if(episodeNumber===null||episodeNumber<1||(seasonNumber===null&&!seasonFromMetadata)){
      seasonNumber=null;episodeNumber=null;seasonFromMetadata=false;
    }
  }
  return {...hints,path,name,fileId:input.file.providerFileId,directoryId:input.directoryId,
    sizeBytes:input.file.sizeBytes,seasonNumber,episodeNumber,quality,...(seasonFromMetadata?{seasonFromMetadata:true}:{})};
}

/** Reparse only unresolved, non-missing files from the persisted inventory.
 * This path must never list the cloud or infer that a file disappeared. */
export function pendingCustomMediaSnapshot(snapshot:CustomLibrarySnapshot):CustomLibrarySnapshot {
  const matched=new Set((snapshot.resolutions??[]).filter(r=>r.status==="matched").map(r=>r.fileId));
  const missing=new Set(snapshot.missingFileIds??[]);
  const files=snapshot.files.filter(f=>!matched.has(f.fileId)&&!missing.has(f.fileId)).map(f=>{
    const parts=f.path.split("/");
    if(parts.pop()!==f.name)return f;
    return parseCustomMediaFile({mediaType:snapshot.root.mediaType,relativeDirectory:parts,directoryId:f.directoryId,
      file:{path:f.name,providerFileId:f.fileId,sizeBytes:f.sizeBytes}})??f;
  });
  return {root:snapshot.root,scannedAt:snapshot.scannedAt,directories:snapshot.directories,files};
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
  const stack:Array<{id:string;parents:string[];listing?:CustomDirectoryListing;seriesNfo?:LocalNfo}>=[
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
    let seriesNfo=node.seriesNfo;
    const nfos=new Map<string,LocalNfo>();
    const nfoFiles=input.reader.readSmallFile?listing.files.filter(f=>/\.nfo$/i.test(f.path)&&f.sizeBytes>0&&f.sizeBytes<=262144).slice(0,300):[];
    for(const sidecar of nfoFiles){
      input.signal?.throwIfAborted();
      try{
        const xml=await input.reader.readSmallFile!(sidecar);
        const parsed=xml?parseLocalNfo(xml):null;
        if(parsed)nfos.set(sidecar.path.toLowerCase(),parsed);
      }catch{input.signal?.throwIfAborted();}
    }
    const show=nfos.get("tvshow.nfo");
    if(show?.kind==="tvshow")seriesNfo=show;
    const videos=listing.files.filter(f=>VIDEO.test(f.path)&&!EXTRA.test([...node.parents,f.path].join("/")));
    for(const file of listing.files) {
      if(seenFiles.has(file.providerFileId))throw Error("CUSTOM_MEDIA_DUPLICATE_FILE");
      seenFiles.add(file.providerFileId);
      let item=parseCustomMediaFile({mediaType:input.root.mediaType,relativeDirectory:node.parents,directoryId:node.id,file});
      if(!item)continue;
      const own=nfos.get(file.path.replace(/\.[^.]+$/,".nfo").toLowerCase())??
        (input.root.mediaType==="movie"&&videos.length===1?nfos.get("movie.nfo"):undefined);
      if(input.root.mediaType==="movie"&&own?.kind==="movie")item=applyLocalNfo(item,own);
      else if(input.root.mediaType!=="movie"){
        if(own?.kind==="episodedetails")item=applyLocalNfo(item,own,seriesNfo);
        else if(seriesNfo)item=applyLocalNfo(item,seriesNfo);
      }
      if(files.size>=limits.maxFiles)throw Error("CUSTOM_MEDIA_SCAN_LIMIT");
      files.set(item.fileId,item);
    }
    for(const child of listing.directories) {
      checkDir(child.id);
      if(discovered>=limits.maxDirectories)throw Error("CUSTOM_MEDIA_SCAN_LIMIT");
      discovered++;
      stack.push({id:child.id,parents:[...node.parents,child.name],...(seriesNfo?{seriesNfo}:{})});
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
