"use client";
import {useState,useTransition} from "react";
import {useRouter} from "next/navigation";
import {getCustomMediaReviewAction,searchCustomMediaMatchesAction,manuallyMatchCustomMediaAction} from "../../app/custom-media-actions";
import type {CustomReviewPage,CustomReviewRow,CustomReviewFilter,CustomReviewCandidate} from "../../lib/custom-media-library/service";

const reasons:Record<string,string>={no_match:"没有精确匹配",ambiguous:"多个候选",unverified_id:"TMDB ID 待验证",
  unknown_episode:"季集信息不明确",metadata_unavailable:"元数据服务不可用",episode_not_in_metadata:"季集不在 TMDB 元数据中"};
export function CustomMediaReview({storageId}:{storageId:string}) {
  const router=useRouter();
  const [open,setOpen]=useState(false);
  const [review,setReview]=useState<CustomReviewPage|null>(null);
  const [query,setQuery]=useState("");
  const [filter,setFilter]=useState<CustomReviewFilter>("pending");
  const [selected,setSelected]=useState<CustomReviewRow|null>(null);
  const [candidateQuery,setCandidateQuery]=useState("");
  const [candidates,setCandidates]=useState<CustomReviewCandidate[]>([]);
  const [tmdbId,setTmdbId]=useState("");
  const [season,setSeason]=useState("");
  const [episode,setEpisode]=useState("");
  const [message,setMessage]=useState("");
  const [pending,startTransition]=useTransition();

  const load=(page:number,nextFilter=filter,nextQuery=query)=>{
    startTransition(async()=>{try{setReview(await getCustomMediaReviewAction(storageId,nextFilter,page,nextQuery));setMessage("");}
      catch{setMessage("无法读取媒体索引。");}});
  };
  const select=(row:CustomReviewRow)=>{
    setSelected(row);setCandidateQuery(row.titleHint);setCandidates([]);
    setTmdbId(row.tmdbId?String(row.tmdbId):"");setSeason(row.seasonNumber===null?"":String(row.seasonNumber));
    setEpisode(row.episodeNumber===null?"":String(row.episodeNumber));setMessage("");
  };
  return <div style={{marginTop:12}}>
    <button type="button" className="secondary-button" disabled={pending} onClick={()=>{setOpen(!open);if(!open)load(0);}}>
      {open?"收起匹配管理":"匹配管理"}
    </button>
    {open?<div style={{marginTop:12}}>
      <form style={{display:"flex",gap:8,flexWrap:"wrap"}} onSubmit={e=>{e.preventDefault();setSelected(null);load(0);}}>
        <select aria-label="匹配状态" value={filter} onChange={e=>{const next=e.target.value as CustomReviewFilter;setFilter(next);setSelected(null);load(0,next);}}>
          <option value="pending">待识别</option><option value="matched">已匹配</option><option value="all">全部文件</option>
        </select>
        <input aria-label="查找索引文件" value={query} onChange={e=>setQuery(e.target.value)} placeholder="名称、路径或 TMDB ID" maxLength={160}/>
        <button type="submit" className="secondary-button" disabled={pending}>查找</button>
      </form>
      <p className="panel-note">手动匹配只更新索引，不修改原文件。下次扫描保留已确认的匹配。</p>
      {review?<><p className="panel-note">{review.total} 个文件 · 第 {review.page+1} 页</p>
        {review.items.map(row=><div key={row.directoryId+":"+row.fileId} className="drive-card" style={{marginTop:8}}>
          <p style={{overflowWrap:"anywhere"}}>{row.path}</p>
          <p className="panel-note">{row.status==="missing"?"文件失效":row.status==="matched"?
            (row.matchedTitle??"已匹配")+" · TMDB "+row.tmdbId+(row.source==="manual"?" · 手动确认":row.source==="nfo"?" · NFO 本地元数据":""):
            reasons[row.reason??""]??"待识别"}</p>
          {row.status!=="missing"?<button type="button" className="secondary-button" disabled={pending} onClick={()=>select(row)}>匹配 / 纠正</button>:null}
        </div>)}
        <div style={{display:"flex",gap:8,marginTop:8}}>
          <button type="button" className="secondary-button" disabled={pending||review.page===0} onClick={()=>load(review.page-1)}>上一页</button>
          <button type="button" className="secondary-button" disabled={pending||(review.page+1)*review.pageSize>=review.total} onClick={()=>load(review.page+1)}>下一页</button>
        </div>
      </>:null}
      {selected?<section className="panel" style={{marginTop:12}}>
        <h3>匹配文件</h3><p style={{overflowWrap:"anywhere"}}>{selected.path}</p>
        <div style={{display:"flex",gap:8,flexWrap:"wrap"}}>
          <input aria-label="搜索 TMDB" value={candidateQuery} onChange={e=>setCandidateQuery(e.target.value)} maxLength={160}/>
          <button type="button" className="secondary-button" disabled={pending||!candidateQuery.trim()} onClick={()=>startTransition(async()=>{
            try{const found=await searchCustomMediaMatchesAction(selected.mediaType,candidateQuery);setCandidates(found);setMessage(found.length?"请选择准确的影视。":"没有候选，可直接填写 TMDB ID。");}
            catch{setMessage("TMDB 搜索失败。");}
          })}>搜索 TMDB</button>
        </div>
        {candidates.map(c=><button type="button" className="filter-pill" key={c.tmdbId} aria-pressed={tmdbId===String(c.tmdbId)}
          onClick={()=>setTmdbId(String(c.tmdbId))}>{c.title} ({c.year}) · {c.tmdbId}</button>)}
        <form style={{marginTop:12,display:"flex",gap:8,alignItems:"center",flexWrap:"wrap"}} onSubmit={e=>{
          e.preventDefault();
          startTransition(async()=>{try{
            const result=await manuallyMatchCustomMediaAction({storageId,directoryId:selected.directoryId,fileId:selected.fileId,
              tmdbId:Number(tmdbId),seasonNumber:selected.mediaType==="movie"?1:Number(season),episodeNumber:selected.mediaType==="movie"?1:Number(episode)});
            setMessage(result.message);
            if(result.ok){setSelected(null);setReview(await getCustomMediaReviewAction(storageId,filter,review?.page??0,query));router.refresh();}
          }catch{setMessage("保存匹配失败。");}});
        }}>
          <label>TMDB ID <input type="number" min={1} step={1} required value={tmdbId} onChange={e=>setTmdbId(e.target.value)} style={{width:110}}/></label>
          {selected.mediaType!=="movie"?<>
            <label>季 <input type="number" min={0} step={1} required value={season} onChange={e=>setSeason(e.target.value)} style={{width:65}}/></label>
            <label>集 <input type="number" min={1} step={1} required value={episode} onChange={e=>setEpisode(e.target.value)} style={{width:65}}/></label>
          </>:null}
          <button type="submit" className="primary-button" disabled={pending}>确认匹配</button>
          <button type="button" className="secondary-button" onClick={()=>setSelected(null)}>取消</button>
        </form>
      </section>:null}
    </div>:null}
    {message?<p className="panel-note" role="status">{message}</p>:null}
  </div>;
}
