/** Small read-only subset of the standard Kodi/Emby XML NFO format.
 * No DTD, external entities, XML processing instructions, URLs, or HTML
 * evaluation. Only explicit local title/identity/episode values are read. */
export interface LocalNfo {
  kind:"movie"|"tvshow"|"episodedetails";
  title:string;originalTitle?:string;year?:number;tmdbId?:number;imdbId?:string;
  season?:number;episode?:number;plot?:string;
}
function decode(s:string):string{
  return s.replace(/&(?:amp|lt|gt|quot|apos|#\d+|#x[0-9a-f]+);/gi,m=>{
    const values:Record<string,string>={"&amp;":"&","&lt;":"<","&gt;":">","&quot;":'"',"&apos;":"'"};
    if(values[m])return values[m]!;
    const n=m.startsWith("&#x")?parseInt(m.slice(3,-1),16):parseInt(m.slice(2,-1),10);
    return Number.isInteger(n)&&n>0&&n<=0x10ffff&&!(n>=0xd800&&n<=0xdfff)?String.fromCodePoint(n):"";
  }).trim();
}
export function parseLocalNfo(xml:string):LocalNfo|null{
  if(xml.length>262144||/<!DOCTYPE|<!ENTITY/i.test(xml))return null;
  const s=xml.replace(/^\uFEFF/,"").replace(/^\s*<\?xml[^?]*\?>/i,"").replace(/<!--[\s\S]*?-->/g,"").trim();
  if(/<\?|<![^[]/.test(s))return null;
  const root=/^<(movie|tvshow|episodedetails)(?:\s[^>]*)?>([\s\S]*)<\/\1>\s*$/i.exec(s);
  if(!root)return null;
  const kind=root[1]!.toLowerCase() as LocalNfo["kind"];
  const body=root[2]!;
  const value=(tag:string,max=512):string|undefined=>{
    const m=new RegExp("<"+tag+"(?:\\s[^>]*)?>([\\s\\S]*?)</"+tag+">","i").exec(body);
    if(!m)return undefined;
    const raw=m[1]!.replace(/^<!\[CDATA\[([\s\S]*?)\]\]>$/,"$1");
    if(/<[^>]+>/.test(raw))return undefined;
    const v=decode(raw).slice(0,max);
    return v||undefined;
  };
  const positive=(s:string|undefined,allowZero=false):number|undefined=>{
    if(s===undefined||!/^\d{1,10}$/.test(s))return undefined;
    const n=Number(s);return Number.isSafeInteger(n)&&(allowZero?n>=0:n>0)?n:undefined;
  };
  const ids=new Set<number>();let imdbId:string|undefined;
  for(const m of body.matchAll(/<uniqueid\b([^>]*)>([^<]*)<\/uniqueid>/gi)){
    const type=/\btype\s*=\s*["'](tmdb|imdb)["']/i.exec(m[1]!)?.[1]?.toLowerCase();
    if(type==="tmdb"){const n=positive(decode(m[2]!));if(n!==undefined)ids.add(n);}
    if(type==="imdb"&&/^tt\d{7,12}$/i.test(m[2]!.trim()))imdbId=m[2]!.trim().toLowerCase();
  }
  const legacy=positive(value("tmdbid"));if(legacy!==undefined)ids.add(legacy);
  if(ids.size>1)return null;
  const imdb=value("imdbid");if(!imdbId&&imdb&&/^tt\d{7,12}$/i.test(imdb))imdbId=imdb.toLowerCase();
  const title=value("title");
  if(!title)return null;
  const year=positive(value("year")??value("premiered")?.slice(0,4));
  const season=positive(value("season"),true),episode=positive(value("episode"));
  const originalTitle=value("originaltitle"),plot=value("plot",12000);
  return {kind,title,...(originalTitle?{originalTitle}:{}),...(year&&year>=1880&&year<=2100?{year}:{}),
    ...(ids.size?{tmdbId:[...ids][0]!}:{}),...(imdbId?{imdbId}:{}),...(season!==undefined?{season}:{}),
    ...(episode!==undefined?{episode}:{}),...(plot?{plot}:{})};
}
export function applyLocalNfo<T extends {titleHint:string;yearHint:number|null;tmdbIdHint:number|null;seasonNumber:number|null;episodeNumber:number|null;ambiguousId?:boolean;localNfo?:LocalNfo;imdbIdHint?:string}>(file:T,nfo:LocalNfo,series?:LocalNfo):T{
  const identity=nfo.kind==="episodedetails"?series:nfo;
  const id=identity?.tmdbId;
  if(id!==undefined&&file.tmdbIdHint!==null&&id!==file.tmdbIdHint)return {...file,ambiguousId:true,tmdbIdHint:null};
  const changed={...file,localNfo:nfo,
    ...(identity?{titleHint:identity.title,yearHint:identity.year??file.yearHint,tmdbIdHint:id??file.tmdbIdHint}:{}),
    ...(identity?.imdbId?{imdbIdHint:identity.imdbId}:{})};
  if(nfo.kind==="episodedetails"&&nfo.season!==undefined&&nfo.episode!==undefined){
    if((file.seasonNumber!==null&&file.seasonNumber!==nfo.season)||(file.episodeNumber!==null&&file.episodeNumber!==nfo.episode)){
      return {...changed,seasonNumber:null,episodeNumber:null};
    }
    return {...changed,seasonNumber:nfo.season,episodeNumber:nfo.episode};
  }
  return changed;
}
