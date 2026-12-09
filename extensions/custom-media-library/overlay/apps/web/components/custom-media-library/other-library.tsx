import Link from "next/link";
import {headers} from "next/headers";
import {customMediaVersionLabel,createVirtualEmbyPlaybackToken,ensureVirtualEmbyToken,encodeEmbyMediaSourceId,formatByteSize,isDirectRedirectStorage,resolvePlaybackStorages,isVirtualEmbyEnabled,localMediaFolders,LOCAL_MEDIA_LIBRARY_ID} from "@media-track/workflow";
import {getCurrentAccountId,getWorkflowRepository,isRemoteRequest} from "../../lib/workflow-runtime";
import {getOtherMedia} from "../../lib/custom-media-library/service";
import {DirectPlayButton} from "../direct-play-button";

export async function OtherLibrary({storageId,folder,query,page,compact=false}:{storageId?:string|undefined;folder?:string;query?:string;page?:number;compact?:boolean}){
  const accountId=await getCurrentAccountId();
  if(!accountId||accountId==="acct_unauthenticated")return null;
  const rows=await getOtherMedia(accountId,storageId).catch(()=>[]);
  const base=storageId?"/w/"+encodeURIComponent(storageId):"/";
  const href=(id:string,q="",n=0)=>base+"?tab=library&type=other&folder="+encodeURIComponent(id)+(q?"&otherq="+encodeURIComponent(q):"")+(n?"&otherpage="+n:"");
  if(compact)return rows.length?<section className="panel" style={{marginBottom:16}}>
    <Link className="secondary-button" href={href(LOCAL_MEDIA_LIBRARY_ID)}>其他 · {rows.length} 个未匹配视频</Link>
    <p className="panel-note">无需刮削，按原目录直接播放。</p>
  </section>:null;
  const folders=localMediaFolders(rows);
  const parent=folder&&folders.has(folder)?folder:LOCAL_MEDIA_LIBRARY_ID;
  const search=(query??"").trim().slice(0,160);
  const children=search?[]:[...folders.values()].filter(f=>f.parentId===parent).sort((a,b)=>a.name.localeCompare(b.name,"zh"));
  const files=rows.filter(row=>{
    const ancestors=[LOCAL_MEDIA_LIBRARY_ID,...row.folders.map(f=>f.id)];
    return search?ancestors.includes(parent)&&row.file.path.toLowerCase().includes(search.toLowerCase()):ancestors.at(-1)===parent;
  }).sort((a,b)=>a.name.localeCompare(b.name,"zh",{numeric:true}));
  const count=children.length+files.length,limit=40,n=Math.max(0,Math.min(page??0,Math.max(0,Math.ceil(count/limit)-1)));
  const visibleFolders=children.slice(n*limit,(n+1)*limit);
  const visibleFiles=files.slice(Math.max(0,n*limit-children.length),Math.max(0,(n+1)*limit-children.length));
  const repo=getWorkflowRepository();
  const auth=await isVirtualEmbyEnabled(repo)?await ensureVirtualEmbyToken(repo,accountId):null;
  const remote=isRemoteRequest(await headers());
  const storages=await resolvePlaybackStorages(repo,[...new Map(visibleFiles.map(row=>[row.storage.id,row.storage])).values()]);
  const directIds=new Set(storages.filter(isDirectRedirectStorage).map(storage=>storage.id));
  return <section className="library-surface">
    <div className="section-heading"><div><h2>其他</h2><p>{rows.length} 个无需 TMDB 即可浏览的视频</p></div>
      <Link className="secondary-button" href={base+"?tab=library"}>全部媒体</Link></div>
    <p className="panel-note"><Link href={href(LOCAL_MEDIA_LIBRARY_ID)}>其他</Link>
      {parent!==LOCAL_MEDIA_LIBRARY_ID?(folders.get(parent)?.ancestors??[]).filter(id=>id!==LOCAL_MEDIA_LIBRARY_ID).concat(parent).map(id=><span key={id}> / <Link href={href(id)}>{folders.get(id)?.name}</Link></span>):null}</p>
    <form action={base} style={{display:"flex",gap:8,flexWrap:"wrap",marginBottom:12}}>
      <input type="hidden" name="tab" value="library"/><input type="hidden" name="type" value="other"/><input type="hidden" name="folder" value={parent}/>
      <input name="otherq" aria-label="搜索其他视频" placeholder="按文件名搜索" defaultValue={search} maxLength={160}/>
      <button type="submit" className="secondary-button">搜索</button>
    </form>
    {visibleFolders.map(f=><Link key={f.id} href={href(f.id)} className="drive-card" style={{display:"block",marginBottom:8}}>
      <strong>{f.name}</strong><p className="panel-note">{f.childCount} 个项目 · 文件夹</p>
    </Link>)}
    {visibleFiles.map(row=><div className="drive-card" key={row.id} style={{marginBottom:8}}>
      <strong style={{overflowWrap:"anywhere"}}>{row.name}</strong><p className="panel-note" style={{overflowWrap:"anywhere"}}>{customMediaVersionLabel(row.file.name,row.file.quality)} · {formatByteSize(row.file.sizeBytes)}</p>
      <p className="panel-note" style={{overflowWrap:"anywhere"}}>{row.file.path}</p>
      {auth&&(!remote||directIds.has(row.storage.id))?<DirectPlayButton embyItemId={row.id}
        playbackToken={createVirtualEmbyPlaybackToken({accountId,itemId:row.id,masterToken:auth})}
        mediaSourceId={encodeEmbyMediaSourceId(row.storage.id,row.file.fileId)} label="播放"/>:
        <p className="panel-note">{auth?"此网盘仅限局域网播放":"请先开启虚拟 Emby 服务"}</p>}
    </div>)}
    {!count?<p className="panel-note">此目录没有待识别视频。</p>:null}
    <div style={{display:"flex",gap:12}}>
      {n>0?<Link className="secondary-button" href={href(parent,search,n-1)}>上一页</Link>:null}
      {(n+1)*limit<count?<Link className="secondary-button" href={href(parent,search,n+1)}>下一页</Link>:null}
    </div>
  </section>;
}
