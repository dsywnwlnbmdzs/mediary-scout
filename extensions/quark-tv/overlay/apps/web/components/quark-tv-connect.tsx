"use client";
import Image from "next/image";
import {useEffect,useState} from "react";
type Relay="none"|"configured"|"extscreen";
type Login={id:string;qr:string;deadline:number};
type ResponseData={error?:string;enabled?:boolean;refreshConfigured?:boolean;configuredAvailable?:boolean;relay?:Relay;id?:string;qr?:string;expiresAt?:number;expiresInMs?:number;loggedIn?:boolean;retrying?:boolean};
class TvHttpError extends Error {constructor(message:string,readonly retryable:boolean){super(message);}}
async function requestTv(storageId:string,body?:Record<string,unknown>):Promise<ResponseData>{
  const response=await fetch("/api/quark/tv"+(body?"":"?storageId="+encodeURIComponent(storageId)),body?{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({storageId,...body}),cache:"no-store",...(body.action==="poll"?{signal:AbortSignal.timeout(35000)}:{})}:{cache:"no-store"});
  const retryable=response.status===408||response.status===429||response.status>=500;
  let value:ResponseData;
  try{value=await response.json() as ResponseData;}
  catch{throw new TvHttpError("服务器返回异常，请检查登录状态或网络连接。",response.ok||retryable);}
  if(!response.ok)throw new TvHttpError(value.error??"请求失败",retryable);
  return value;
}
function messageOf(error:unknown){return error instanceof Error?error.message:"请求失败";}
export function QuarkTvConnect({storageId}:{storageId:string}){
  const [expanded,setExpanded]=useState(false),[enabled,setEnabled]=useState<boolean|null>(null);
  const [refresh,setRefresh]=useState(false),[configured,setConfigured]=useState(false),[relay,setRelay]=useState<Relay>("none"),[consent,setConsent]=useState(false);
  const [deviceId,setDeviceId]=useState(""),[accessToken,setAccessToken]=useState(""),[refreshToken,setRefreshToken]=useState("");
  const [message,setMessage]=useState(""),[busy,setBusy]=useState(false),[login,setLogin]=useState<Login|null>(null);
  const [importJson,setImportJson]=useState("");
  const [remaining,setRemaining]=useState(0);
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
      if(!v.id||!v.qr||typeof v.expiresInMs!=="number"||!Number.isFinite(v.expiresInMs)||v.expiresInMs<=0||v.expiresInMs>180000)throw Error("二维码返回无效");
      setRemaining(Math.ceil(v.expiresInMs/1000));
      setLogin({id:v.id,qr:v.qr,deadline:performance.now()+v.expiresInMs});setMessage("等待扫码：请使用夸克 App 扫码，并在手机上确认登录。");
    }catch(error){setMessage(messageOf(error));}finally{setBusy(false);}
  }
  useEffect(()=>{
    if(!login)return;
    let stopped=false,timer:ReturnType<typeof setTimeout>|undefined;
    // Use server-provided duration and monotonic browser time, not a comparison
    // between the browser and Docker host wall clocks.
    const tick=setInterval(()=>setRemaining(Math.max(0,Math.ceil((login.deadline-performance.now())/1000))),1000);
    const poll=async()=>{
      if(stopped)return;
      if(performance.now()>=login.deadline){setLogin(null);setMessage("二维码已过期，请重新获取。");void requestTv(storageId,{action:"cancel",id:login.id}).catch(()=>{});return;}
      let delay=2500;
      try{
        const v=await requestTv(storageId,{action:"poll",id:login.id});
        if(stopped)return;
        if(v.loggedIn){setEnabled(true);setRefresh(true);setConsent(false);clearSecrets();setLogin(null);setMessage("TV 扫码授权成功，已校验网盘归属并启用。");return;}
        if(v.retrying){delay=5000;setMessage("夸克授权状态暂时无法读取，二维码保留，正在自动重试。");}
        else setMessage("等待扫码或手机确认授权，请保持此页面打开。");
      }catch(error){
        if(stopped)return;
        if(error instanceof TvHttpError&&!error.retryable){setLogin(null);setMessage(messageOf(error));return;}
        delay=5000;setMessage("连接暂时中断，二维码保留，正在自动重试。");
      }
      if(!stopped)timer=setTimeout(()=>void poll(),delay);
    };
    timer=setTimeout(()=>void poll(),2000);
    return()=>{stopped=true;clearInterval(tick);if(timer!==undefined)clearTimeout(timer);};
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
      {login&&<div style={{display:"grid",gap:8,justifyItems:"start"}}><Image src={login.qr} alt="夸克 TV 登录二维码" width={230} height={230} unoptimized/><span>二维码剩余有效时间：{remaining} 秒</span><button type="button" onClick={()=>void cancel()}>取消扫码</button></div>}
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
