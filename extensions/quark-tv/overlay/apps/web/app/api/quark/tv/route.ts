import { NextResponse,type NextRequest } from "next/server";
import { requireAuthenticatedAccountId,getWorkflowRepository } from "../../../../lib/workflow-runtime";
import { configureQuarkTv,quarkTvStatus,parseQuarkTvRelay,startQuarkTvLogin,pollQuarkTvLogin,cancelQuarkTvLogin,setQuarkTvRelay } from "../../../../lib/quark-tv-runtime";
import { isQuarkTvSameOrigin } from "../../../../lib/quark-tv-origin";
const json=(body:unknown,status=200)=>NextResponse.json(body,{status,headers:{"Cache-Control":"no-store"}});
export async function GET(request:NextRequest){
  try{
    const accountId=await requireAuthenticatedAccountId(),storageId=request.nextUrl.searchParams.get("storageId")??"";
    return json(await quarkTvStatus(getWorkflowRepository(),accountId,storageId));
  }catch{return json({error:"无法读取夸克 TV 设置"},403);}
}
export async function POST(request:NextRequest){
  if(!isQuarkTvSameOrigin(request.headers))return json({error:"请求来源不匹配"},403);
  if(!request.headers.get("content-type")?.startsWith("application/json"))return json({error:"无效请求"},415);
  try{
    const accountId=await requireAuthenticatedAccountId();
    const raw=await request.text();
    if(Buffer.byteLength(raw)>24000)return json({error:"请求过大"},413);
    const body=JSON.parse(raw) as {storageId?:unknown;credential?:unknown;action?:unknown;relay?:unknown;consent?:unknown;id?:unknown};
    if(!body||typeof body.storageId!=="string"||!body.storageId||body.storageId.length>256)return json({error:"无效请求"},400);
    const storageId=body.storageId,repo=getWorkflowRepository();
    if(body.action==="start")return json(await startQuarkTvLogin(repo,accountId,storageId,parseQuarkTvRelay(body.relay,body.consent)));
    if(body.action==="poll"||body.action==="cancel"){
      if(typeof body.id!=="string"||body.id.length!==36)return json({error:"无效登录会话"},400);
      if(body.action==="poll")return json(await pollQuarkTvLogin(repo,accountId,storageId,body.id));
      cancelQuarkTvLogin(accountId,storageId,body.id);return json({ok:true});
    }
    if(body.action==="relay"){await setQuarkTvRelay(repo,accountId,storageId,parseQuarkTvRelay(body.relay,body.consent));return json({ok:true});}
    if((body.action!==undefined&&body.action!=="import")||!("credential" in body))return json({error:"无效请求"},400);
    await configureQuarkTv(repo,accountId,storageId,body.credential,body.credential===null?"none":parseQuarkTvRelay(body.relay,body.consent));
    return json({ok:true});
  }catch(error){
    const code=error instanceof Error?error.message:"";
    const message=code==="QUARK_TV_ACCOUNT_MISMATCH"?"TV 登录账号与已绑定的夸克网盘不一致。":code==="QUARK_TV_PROVISION_FIRST"?"请先连接夸克并完成媒体目录初始化。":code==="QUARK_TV_RELAY_CONSENT_REQUIRED"?"请先选择授权服务并确认其风险。":code==="QUARK_TV_LOGIN_EXPIRED"?"登录二维码已过期或取消，请重新获取。":code==="QUARK_TV_LOGIN_BUSY"?"登录会话已满，请稍后重试。":code==="QUARK_TV_POLL_REJECTED"?"夸克拒绝查询扫码授权状态（非等待扫码响应），请重新获取二维码；未覆盖原配置。":code==="QUARK_TV_LOGIN_EXCHANGE_FAILED"?"扫码授权码交换失败或结果不确定，请重新获取二维码；未覆盖原配置。":code==="QUARK_TV_LOGIN_VALIDATION_FAILED"?"已收到扫码授权，但读取网盘验证失败，请重新授权；未覆盖原配置。":code==="QUARK_TV_BINDING_CHANGED"||code==="QUARK_TV_CREDENTIAL_CHANGED"?"网盘绑定或授权配置已变更，请重新操作。":code==="QUARK_TV_NOT_ENABLED"?"请先完成 TV 授权。":"TV 授权或第三方接口请求失败，原配置未被覆盖。";
    return json({error:message},400);
  }
}
