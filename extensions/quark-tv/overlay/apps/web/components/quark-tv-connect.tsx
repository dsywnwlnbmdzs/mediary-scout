"use client";
import Image from "next/image";
import {useEffect,useState} from "react";
type Relay="none"|"configured"|"extscreen";
type Login={id:string;qr:string;expiresAt:number};
type ResponseData={error?:string;enabled?:boolean;refreshConfigured?:boolean;configuredAvailable?:boolean;relay?:Relay;id?:string;qr?:string;expiresAt?:number;loggedIn?:boolean};
async function requestTv(storageId:string,body?:Record<string,unknown>):Promise<ResponseData>{
  const response=await fetch("/api/quark/tv"+(body?"":"?storageId="+encodeURIComponent(storageId)),body?{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({storageId,...body}),cache:"no-store"}:{cache:"no-store"});
  const value=await response.json() as ResponseData;
  if(!response.ok)throw Error(value.error??"请求失败");
  return value;
}
function messageOf(error:unknown){return error instanceof Error?error.message:"请求失败";}
export function QuarkTvConnect({storageId}:{storageId:string}){
  const [expanded,setExpanded]=useState(false),[enabled,setEnabled]=useState<boolean|null>(null);
  const [refresh,setRefresh]=useState(false),[configured,setConfigured]=useState(false),[relay,setRelay]=useState<Relay>("none"),[consent,setConsent]=useState(false);
  const [deviceId,setDeviceId]=useState(""),[accessToken,setAccessToken]=useState(""),[refreshToken,setRefreshToken]=useState("");
  const [message,setMessage]=useState(""),[busy,setBusy]=useState(false),[login,setLogin]=useState<Login|null>(null);
  const [importJson,setImportJson]=useState("");
  async function loadStatus(){
    const v=await requestTv(storageId);setEnabled(v.enabled===true);setRefresh(v.refreshConfigured===true);setConfigured(v.configuredAvailable===true);setRelay(v.relay??"none");setConsent(false);
  }
  async function cancel(){
    if(!login)return;
    const id=login.id;setLogin(null);
    try{await requestTv(storageId,{action:"cancel",id});}catch{}
  }
  async function open(){
    if(expanded){await cancel();setExpanded(false);return;}
    setExpanded(true);setMessage("");
    try{await loadStatus();}catch{setMessage("无法读取 TV 配置");}
  }
  function clearSecrets(){setDeviceId("");setAccessToken("");setRefreshToken("");setImportJson("");}
  function importFields(){
    try{
      const value=JSON.parse(importJson) as Record<string,unknown>;
      const d=value.deviceId??value.deviceID??value.device_id,a=value.accessToken??value.access_token,r=value.refreshToken??value.refresh_token??"";
      if(typeof d!=="string"||typeof a!=="string"||typeof r!=="string"||!d||!a)throw Error();
      setDeviceId(d);setAccessToken(a);setRefreshToken(r);setImportJson("");setMessage("已读取授权字段，验证后才会保存。");
    }catch{setMessage("无法读取 JSON，请导入 quarkDav 的 token.json 格式。");}
  }
  async function save(disable=false){
    setBusy(true);setMessage("");
    try{
      await requestTv(storageId,{action:"import",credential:disable?null:{deviceId,accessToken,...(refreshToken?{refreshToken}:{})},relay,consent});
      clearSecrets();await loadStatus();
      setMessage(disable?"已恢复原 Web 读取驱动":"TV 读取驱动已启用；转存等写操作仍使用原 Cookie 授权。");
    }catch(error){setMessage(messageOf(error));}finally{setBusy(false);}
  }
  async function saveRelay(){
    setBusy(true);setMessage("");
    try{await requestTv(storageId,{action:"relay",relay,consent});await loadStatus();setMessage("已更新续期服务选择。");}
    catch(error){setMessage(messageOf(error));}finally{setBusy(false);}
  }
  async function start(){
    setBusy(true);setMessage("");
    try{
      const v=await requestTv(storageId,{action:"start",relay,consent});
      if(!v.id||!v.qr||!v.expiresAt)throw Error("二维码返回无效");
      setLogin({id:v.id,qr:v.qr,expiresAt:v.expiresAt});setMessage("请使用夸克 App 扫码，并在手机上确认登录。");
    }catch(error){setMessage(messageOf(error));}finally{setBusy(false);}
  }
  useEffect(()=>{
    if(!login)return;
    let stopped=false,timer:ReturnType<typeof setTimeout>|undefined;
    const poll=async()=>{
      if(stopped)return;
      if(Date.now()>=login.expiresAt){setLogin(null);setMessage("二维码已过期，请重新获取。");void requestTv(storageId,{action:"cancel",id:login.id}).catch(()=>{});return;}
      try{
        const v=await requestTv(storageId,{action:"poll",id:login.id});
        if(stopped)return;
        if(v.loggedIn){setEnabled(true);setRefresh(true);setConsent(false);clearSecrets();setLogin(null);setMessage("TV 扫码授权成功，已校验网盘归属并启用。");return;}
      }catch(error){if(!stopped){setLogin(null);setMessage(messageOf(error));}return;}
      if(!stopped)timer=setTimeout(()=>void poll(),2500);
    };
    timer=setTimeout(()=>void poll(),1500);
    return()=>{stopped=true;if(timer!==undefined)clearTimeout(timer);};
  },[login,storageId]);
  const allowed=relay==="none"||consent;
  return <div style={{marginTop:8}}>
    <button type="button" disabled={busy} onClick={()=>void open()}>夸克 TV · 302 直连{enabled===true?"（已启用）":""}</button>
    {expanded&&<div style={{display:"grid",gap:8,marginTop:8}}>
      <p className="panel-note">TV 仅支持读取和播放，原 Cookie 继续用于转存和写入；不会自动切回中转。{refresh?"此网盘已启用选定的续期服务。":"当前未启用可用的自动续期。"}</p>
      <label>第三方授权与续期服务
        <select disabled={busy||Boolean(login)} value={relay} onChange={e=>{setRelay(e.target.value as Relay);setConsent(false);}}>
          <option value="none">关闭（手动导入，不调用第三方）</option>
          <option value="extscreen">Extscreen（HTTP，不加密）</option>
          <option value="configured" disabled={!configured}>管理员配置的 HTTPS 服务</option>
        </select>
      </label>
      {relay!=="none"&&<label><input type="checkbox" checked={consent} disabled={busy||Boolean(login)} onChange={e=>setConsent(e.target.checked)}/> {relay==="extscreen"?"我同意将扫码授权码和刷新令牌发送到 Extscreen 明文 HTTP 服务，存在截获及第三方访问风险。":"我信任管理员配置的 HTTPS 服务，同意向其发送授权码和刷新令牌。"}</label>}
      <button type="button" disabled={busy||Boolean(login)||relay==="none"||!allowed} onClick={()=>void start()}>获取 TV 登录二维码</button>
      {login&&<div style={{display:"grid",gap:8,justifyItems:"start"}}><Image src={login.qr} alt="夸克 TV 登录二维码" width={230} height={230} unoptimized/><button type="button" onClick={()=>void cancel()}>取消扫码</button></div>}
      {enabled&&<button type="button" disabled={busy||Boolean(login)||!allowed} onClick={()=>void saveRelay()}>保存续期服务选择</button>}
      <details>
        <summary>手动导入 TV 授权凭据</summary>
        <div style={{display:"grid",gap:8,marginTop:8}}>
          <textarea aria-label="quarkDav 授权 JSON" placeholder="可选：粘贴本人 quarkDav 的 token.json" value={importJson} disabled={busy||Boolean(login)} onChange={e=>setImportJson(e.target.value)}/>
          <button type="button" disabled={busy||Boolean(login)||!importJson||importJson.length>24000} onClick={importFields}>读取 JSON</button>
          <input aria-label="TV Device ID" placeholder="Device ID" value={deviceId} disabled={busy||Boolean(login)} onChange={e=>setDeviceId(e.target.value)} autoComplete="off"/>
          <input type="password" aria-label="TV Access Token" placeholder="Access Token" value={accessToken} disabled={busy||Boolean(login)} onChange={e=>setAccessToken(e.target.value)} autoComplete="new-password"/>
          <input type="password" aria-label="TV Refresh Token" placeholder="Refresh Token（可选）" value={refreshToken} disabled={busy||Boolean(login)} onChange={e=>setRefreshToken(e.target.value)} autoComplete="new-password"/>
          <button type="button" disabled={busy||Boolean(login)||!deviceId||!accessToken||!allowed} onClick={()=>void save()}>验证并启用 TV</button>
        </div>
      </details>
      {enabled&&<button type="button" disabled={busy||Boolean(login)} onClick={()=>void save(true)}>停用 TV</button>}
      {message&&<p role="status">{message}</p>}
    </div>}
  </div>;
}
