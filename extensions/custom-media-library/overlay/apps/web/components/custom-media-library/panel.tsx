"use client";
import {useEffect,useState,useTransition} from "react";
import {useRouter} from "next/navigation";
import {startCustomMediaScanAction} from "../../app/custom-media-actions";
import type {CustomMediaDriveView} from "../../lib/custom-media-library/service";

export function CustomMediaPanel({drives}:{drives:CustomMediaDriveView[]}) {
  const router=useRouter();
  const [pending,startTransition]=useTransition();
  const [message,setMessage]=useState("");
  const running=drives.some(d=>d.job?.status==="running");
  useEffect(()=>{
    if(!running)return;
    const timer=setInterval(()=>router.refresh(),5000);
    return ()=>clearInterval(timer);
  },[running,router]);
  return <section className="panel" style={{maxWidth:720,marginTop:24}}>
    <div className="panel-header"><div><h2 className="panel-title">自有媒体库（开发预览）</h2>
      <p className="panel-note">只读扫描已有目录，不移动、删除、改名或转存任何文件。当前仅验证索引与识别，尚未接入首页和播放。</p></div></div>
    <p className="panel-note">自动发现 我的媒体库/电影、我的媒体库/电视剧、我的媒体库/动漫。</p>
    {drives.length===0?<p className="panel-note">请先绑定115或夸克网盘。</p>:null}
    {drives.map(d=><div className="drive-card" key={d.id} style={{marginTop:12}}>
      <div className="drive-card-head"><strong>{d.label}</strong></div>
      <p className="panel-note">{d.job?d.job.stage+(d.job.total>0?" "+d.job.done+"/"+d.job.total:""):"尚未扫描"}</p>
      {d.job?.status==="interrupted"?<p className="panel-note">上次任务中断，可以重新扫描；已完成的索引保留。</p>:null}
      <ul>{d.libraries.map(lib=><li key={lib.directoryId}>{lib.name}：{lib.files} 个视频，{lib.matched} 已匹配，{lib.pending} 待识别</li>)}</ul>
      <button className="primary-button" type="button" disabled={pending || !d.active || d.job?.status==="running"}
        onClick={()=>startTransition(async()=>{try{const result=await startCustomMediaScanAction(d.id);setMessage(result.message);router.refresh();}
          catch{setMessage("扫描请求失败。");}})}>
        {d.job?.status==="running"?"正在扫描":"扫描媒体库"}
      </button>
    </div>)}
    {message?<p className="panel-note" role="status">{message}</p>:null}
  </section>;
}
