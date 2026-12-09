"use server";
import {revalidatePath} from "next/cache";
import {editExternalService,externalServiceSetting,isExternalServiceId,EXTERNAL_PROXY_SETTING,editExternalProxy} from "@media-track/workflow";
import {resolveCurrentIsOwner} from "../lib/settings-attention-server";
import {isDemoMode} from "../lib/demo-mode";
import {getWorkflowRepository} from "../lib/workflow-runtime";
import {readInstanceExternalService,readInstanceExternalProxy} from "../lib/external-services";
import {beginRe0Authorization,checkRe0Account,clearRe0Pending,unlinkRe0Account,withRe0Lock} from "../lib/re0-oauth-server";
export type ExternalSettingsResult={ok:boolean;message:string;redirectTo?:string};
const safe=new Set(["无效影巢回调地址","影巢 API 必须使用 HTTPS","API 地址过长","API 地址必须为 HTTP/HTTPS，不能包含凭据、查询参数或片段","配置值过长","启用前请填写 API 地址","启用前请填写凭据","启用前请填写模型名称","启用 Responses API 前请填写 API Key","无效 API 协议","无效推理等级","代理地址只能包含 HTTP/HTTPS 协议、主机和端口","无效代理认证配置"]);
function invalid(e:unknown):ExternalSettingsResult{return {ok:false,message:e instanceof Error&&safe.has(e.message)?e.message:"配置无效，请检查输入内容。"};}
const denied={ok:false,message:"只有管理员可以管理第三方服务。"},failed={ok:false,message:"保存失败，请检查数据库或稍后重试。"};
export async function saveExternalServiceAction(form:FormData):Promise<ExternalSettingsResult>{
  try{
    if(isDemoMode()||!(await resolveCurrentIsOwner()))return denied;
    const id=form.get("service");
    if(!isExternalServiceId(id))return {ok:false,message:"未知服务。"};
    const operation=form.get("operation");
    const save=async():Promise<ExternalSettingsResult>=>{
    if(id==="re0"&&operation==="unlink"){await unlinkRe0Account();revalidatePath("/settings");return {ok:true,message:"已解除本地账号绑定并关闭影巢。"};}
    if(id==="re0"&&operation==="check"){const ok=await checkRe0Account();revalidatePath("/settings");return {ok,message:ok?"影巢授权有效，账号信息已更新。":"授权检查失败，请检查网络、代理或重新授权。"};}
    const prior=await readInstanceExternalService(id),reset=operation==="reset";
    let next;
    try{
      next=editExternalService(id,prior,{
        enabled:form.get("enabled")==="on"||(id==="re0"&&operation==="authorize"),useProxy:form.get("useProxy")==="on",
        endpoint:String(form.get("endpoint")??prior.endpoint),secret:String(form.get("secret")??""),
        model:String(form.get("model")??prior.model),clearSecret:form.get("clearSecret")==="on",secondarySecret:String(form.get("secondarySecret")??""),clearSecondarySecret:form.get("clearSecondarySecret")==="on",reset,
        ...(id==="re0"?{re0ClientId:String(form.get("re0ClientId")??prior.re0ClientId??""),re0RedirectUri:String(form.get("re0RedirectUri")??prior.re0RedirectUri??"")} : {}),
        ...(id==="llm"?{protocol:String(form.get("protocol")??prior.protocol??"chat"),reasoningEffort:String(form.get("reasoningEffort")??prior.reasoningEffort??"default"),storeResponses:form.get("storeResponses")==="on"}:{}),
      });
    }catch(e){return invalid(e);}
    if(next.enabled&&next.useProxy&&!(await readInstanceExternalProxy()).endpoint)return {ok:false,message:"请先配置通用代理服务器。"};
    if(id==="re0")await clearRe0Pending();
    await getWorkflowRepository().setSetting(externalServiceSetting(id),JSON.stringify(next));
    revalidatePath("/settings");
    if(id==="re0"&&operation==="authorize"){try{return {ok:true,message:"正在打开影巢授权页面…",redirectTo:await beginRe0Authorization(next)};}catch(e){return {ok:false,message:e instanceof Error&&e.message==="RE0_CALLBACK_ORIGIN_MISMATCH"?"请从已登记的回调地址对应域名打开巡影，再发起授权。":"请先配置有效的影巢 Client ID、应用 Secret 和回调地址。"};}}
    return {ok:true,message:reset?"已恢复作者默认值并关闭。":next.enabled?"已保存并启用。":"已保存，服务已关闭。"};
    };
    return id==="re0"?await withRe0Lock(save):await save();
  }catch{return failed;}
}
export async function saveExternalProxyAction(form:FormData):Promise<ExternalSettingsResult>{
  try{
    if(isDemoMode()||!(await resolveCurrentIsOwner()))return denied;
    const prior=await readInstanceExternalProxy();
    let next;
    try{next=editExternalProxy(prior,{endpoint:String(form.get("endpoint")??""),username:String(form.get("username")??""),password:String(form.get("password")??""),clearPassword:form.get("clearPassword")==="on",reset:form.get("operation")==="reset"});}catch(e){return invalid(e);}
    await getWorkflowRepository().setSetting(EXTERNAL_PROXY_SETTING,JSON.stringify(next));
    revalidatePath("/settings");
    return {ok:true,message:next.endpoint?"代理配置已保存。":"代理配置已清空。"};
  }catch{return failed;}
}
