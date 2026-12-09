"use client";
import {useState} from "react";
export function QuarkTvConnect({storageId}:{storageId:string}){
  const [expanded,setExpanded]=useState(false),[enabled,setEnabled]=useState<boolean|null>(null);
  const [refresh,setRefresh]=useState(false),[deviceId,setDeviceId]=useState(""),[accessToken,setAccessToken]=useState(""),[refreshToken,setRefreshToken]=useState("");
  const [message,setMessage]=useState(""),[busy,setBusy]=useState(false);
  async function open(){
    setExpanded(!expanded);
    if(expanded)return;
    try{const r=await fetch("/api/quark/tv?storageId="+encodeURIComponent(storageId),{cache:"no-store"});
      if(!r.ok)throw Error();const v=await r.json();setEnabled(v.enabled===true);setRefresh(v.refreshConfigured===true);
    }catch{setMessage("无法读取 TV 配置");}
  }
  async function save(disable=false){
    setBusy(true);setMessage("");
    try{
      const response=await fetch("/api/quark/tv",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({storageId,credential:disable?null:{deviceId,accessToken,...(refreshToken?{refreshToken}:{})}})});
      const result=await response.json();
      if(!response.ok){setMessage(result.error??"保存失败");return;}
      setEnabled(!disable);setDeviceId("");setAccessToken("");setRefreshToken("");
      setMessage(disable?"已恢复原 Web 读取驱动":"TV 读取驱动已启用；转存等写操作仍使用原 Cookie 授权。");
    }catch{setMessage("请求失败");}finally{setBusy(false);}
  }
  return <div style={{marginTop:8}}>
    <button type="button" onClick={()=>void open()}>夸克 TV · 302 直连{enabled===true?"（已启用）":""}</button>
    {expanded&&<div style={{display:"grid",gap:8,marginTop:8}}>
      <p className="panel-note">导入你本人已授权的 TV 登录凭据。TV 仅支持读取和播放，原 Cookie 继续用于转存和写入；不会自动切回中转。{refresh?"已配置 HTTPS 续期服务。":"未配置续期服务，失效后需要重新授权。"}</p>
      <input aria-label="TV Device ID" placeholder="Device ID" value={deviceId} onChange={e=>setDeviceId(e.target.value)} autoComplete="off"/>
      <input type="password" aria-label="TV Access Token" placeholder="Access Token" value={accessToken} onChange={e=>setAccessToken(e.target.value)} autoComplete="new-password"/>
      <input type="password" aria-label="TV Refresh Token" placeholder="Refresh Token（可选）" value={refreshToken} onChange={e=>setRefreshToken(e.target.value)} autoComplete="new-password"/>
      <button type="button" disabled={busy||!deviceId||!accessToken} onClick={()=>void save()}>验证并启用 TV</button>
      {enabled&&<button type="button" disabled={busy} onClick={()=>void save(true)}>停用 TV</button>}
      {message&&<p role="status">{message}</p>}
    </div>}
  </div>;
}
