import Link from "next/link";
import {customMediaVersionLabel,buildEmbyItemId,createVirtualEmbyPlaybackToken,encodeEmbyMediaSourceId,formatByteSize,isDirectRedirectStorage,resolvePlaybackStorages} from "@media-track/workflow";
import {DirectPlayButton} from "../direct-play-button";
import {BackLink} from "../back-link";
import {getWorkflowRepository} from "../../lib/workflow-runtime";
import type {CustomMediaDetail} from "../../lib/custom-media-library/detail";

export async function CustomMediaTitlePanel({detail,auth,allowProxyStreams,standalone,backLabel,backHref}:{
  detail:CustomMediaDetail;auth:{accountId:string;masterToken:string}|null;allowProxyStreams:boolean;
  standalone:boolean;backLabel:string;backHref:string;
}) {
  const {title,files}=detail;
  const storages=await resolvePlaybackStorages(getWorkflowRepository(),[...new Map(files.map(row=>[row.storage.id,row.storage])).values()]);
  const directIds=new Set(storages.filter(isDirectRedirectStorage).map(storage=>storage.id));
  const groups=new Map<string,typeof files>();
  for(const row of files) {
    const code=row.copy.episodeCode;
    const list=groups.get(code)??[];
    list.push(row);groups.set(code,list);
  }
  return <section className="panel" style={{marginTop:24}}>
    {standalone?<><BackLink label={backLabel} fallbackHref={backHref}/>
      <div style={{display:"flex",gap:16,alignItems:"flex-start",marginBottom:20}}>
        {title.posterPath?
          // eslint-disable-next-line @next/next/no-img-element
          <img src={"/api/artwork/w342"+title.posterPath} alt="" style={{width:112,borderRadius:8}}/>:null}
        <div><h1>{title.title} ({title.year})</h1><p className="panel-note">自有媒体 · 不参与自动获取或巡检</p>
          {title.overview?<p>{title.overview}</p>:null}
          <Link className="secondary-button" href={"/?q="+encodeURIComponent(title.title)}>搜索其他资源</Link>
        </div></div></>:null}
    <div className="panel-header"><div><h2 className="panel-title">自有媒体片源</h2><p className="panel-note">{files.length} 个文件版本 · 原始文件只读保护</p></div></div>
    {!auth?<p className="panel-note">请先在设置中开启虚拟 Emby 服务以播放。</p>:null}
    {[...groups].map(([code,versions])=><div key={code} style={{marginBottom:16}}>
      {title.type!=="movie"?<h3>{code}</h3>:null}
      {versions.map(row=>{
        const {file,storage}=row;
        const direct=directIds.has(storage.id);
        const eligible=allowProxyStreams||direct;
        const itemId=title.type==="movie"?buildEmbyItemId({kind:"movie",tmdbId:title.tmdbId}):
          buildEmbyItemId({kind:"episode",mediaType:title.type,tmdbId:title.tmdbId,
            seasonNumber:file.seasonNumber??1,episodeNumber:file.episodeNumber??1});
        const brand=storage.provider==="pan115"?"115":"夸克";
        return <div className="drive-card" key={row.state.season.id} style={{marginTop:8}}>
          <div style={{display:"flex",gap:12,justifyContent:"space-between",alignItems:"center",flexWrap:"wrap"}}>
            <div style={{minWidth:0,overflowWrap:"anywhere"}}><strong>{brand} · {customMediaVersionLabel(file.name,file.quality)}</strong>
              <p className="panel-note">{file.name} · {formatByteSize(file.sizeBytes)}</p>
              <p className="panel-note">{direct?"302 直链":eligible?"局域网流式代理":"仅局域网播放"}</p></div>
            {auth&&eligible?<DirectPlayButton embyItemId={itemId}
              playbackToken={createVirtualEmbyPlaybackToken({accountId:auth.accountId,itemId,masterToken:auth.masterToken})}
              mediaSourceId={encodeEmbyMediaSourceId(storage.id,file.fileId)} label="播放此版本"/>:null}
          </div>
        </div>;
      })}
    </div>)}
  </section>;
}
