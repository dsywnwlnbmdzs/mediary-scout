import {connection} from "next/server";
import {headers} from "next/headers";
import {Suspense} from "react";
import {resolveRequestOriginOrNull} from "../../lib/request-origin";
import {Re0OAuthNotice} from "./re0-oauth-notice";
import {EXTERNAL_SERVICE_DEFAULTS} from "@media-track/workflow";
import {resolveCurrentIsOwner} from "../../lib/settings-attention-server";
import {externalServiceAdminView,externalProxyAdminView} from "../../lib/external-services";
import {saveExternalServiceAction,saveExternalProxyAction} from "../../app/external-service-actions";
import {isDemoMode} from "../../lib/demo-mode";
import {ExternalConfigForm} from "./external-config-form";

export async function ExternalServicesSection(){
  await connection();
  if(isDemoMode()||!(await resolveCurrentIsOwner()))return null;
  const [rows,proxy]=await Promise.all([externalServiceAdminView(),externalProxyAdminView()]);
  const origin=resolveRequestOriginOrNull(await headers());
  const suggestedCallback=origin?origin+"/api/re0/oauth/callback":"";
  return <section className="panel" style={{maxWidth:800}}>
    <h2>第三方服务与隐私</h2>
    <p className="panel-note">所有可选外部服务默认关闭，管理员逐项授权。保存地址与恢复作者默认值均不进行联网测试。改变地址会清除旧凭据，恢复默认会同时关闭该服务。已绑定网盘的扫描和播放不受这些开关限制。</p>
    <ExternalConfigForm revision={JSON.stringify(proxy)} action={saveExternalProxyAction}>
      <strong>通用代理服务器</strong>
      <p className="panel-note">HTTP / HTTPS 正向代理，仅供勾选「通过代理访问」的服务使用。留空表示未配置，代理不可用时不会回退直连。不影响115的302跳转、夸克局域网播放或网盘文件访问。</p>
      <label>代理服务器地址<input name="endpoint" type="url" defaultValue={proxy.endpoint} placeholder="http://192.168.1.1:7890" style={{width:"100%"}}/></label>
      <label>用户名（可选）<input name="username" autoComplete="off" defaultValue={proxy.username} style={{width:"100%"}}/></label>
      <label>密码（可选）<input name="password" type="password" autoComplete="new-password" placeholder={proxy.passwordSet?"已保存，留空保留":"无需认证可留空"} style={{width:"100%"}}/></label>
      {proxy.passwordSet?<label><input type="checkbox" name="clearPassword"/> 清除已保存代理密码</label>:null}
      <div style={{display:"flex",gap:8,flexWrap:"wrap"}}><button type="submit" className="primary-button" name="operation" value="save">保存代理配置</button>
        <button type="submit" className="secondary-button" name="operation" value="reset" formNoValidate>清空代理配置</button></div>
    </ExternalConfigForm>
    {rows.map(row=>{
      const def:{label:string;endpoint:string;secretLabel?:string;secondarySecretLabel?:string;model?:string}=EXTERNAL_SERVICE_DEFAULTS[row.id];
      return <ExternalConfigForm key={row.id} revision={JSON.stringify(row)} action={saveExternalServiceAction}>
        <input type="hidden" name="service" value={row.id}/>
        <div style={{display:"flex",justifyContent:"space-between",gap:8,alignItems:"center",flexWrap:"wrap"}}><strong>{def.label}</strong>
          <span>{row.enabled?"已授权":"已关闭"}</span></div>
        <label><input type="checkbox" name="enabled" defaultChecked={row.enabled}/> 启用此服务</label>
        <label><input type="checkbox" name="useProxy" defaultChecked={row.useProxy}/> 通过代理服务器访问</label>
        {row.useProxy&&!proxy.endpoint?<p className="panel-note">代理尚未配置；此服务不会自动直连。</p>:null}
        {row.id!=="mediaRefresh"?<label>API 地址<input name="endpoint" type="url" defaultValue={row.endpoint} placeholder={def.endpoint||"https://..."} style={{width:"100%"}}/></label>:<p className="panel-note">启用后使用「巡检与通知」中的原有服务器地址和令牌。</p>}
        {row.id==="llm"?<>
          <label>API 协议<select name="protocol" defaultValue={row.protocol??"chat"} style={{width:"100%"}}><option value="chat">Chat Completions（兼容原版）</option><option value="responses">OpenAI Responses API</option></select></label>
          <label>推理等级（Responses API）<select name="reasoningEffort" defaultValue={row.reasoningEffort??"default"} style={{width:"100%"}}><option value="default">模型默认</option><option value="none">无 / none</option><option value="low">低 / low</option><option value="medium">中 / medium</option><option value="high">高 / high</option><option value="xhigh">极高 / xhigh</option><option value="max">最大 / max</option></select></label>
          <label><input type="checkbox" name="storeResponses" defaultChecked={row.storeResponses===true}/> 允许 Responses API 保存响应（默认关闭）</label>
          <p className="panel-note">OpenAI GPT-6 系列工具调用建议选择 Responses；地址填 https://api.openai.com/v1，不要加接口后缀。仅选择模型支持的推理等级。原 Chat Completions 兼容服务保持原行为；官方 GPT-6 Luna 使用 Chat 时固定为 none。</p>
        </>:null}
        {def.model!==undefined?<label>模型名称<input name="model" defaultValue={row.model} style={{width:"100%"}}/></label>:null}
        {def.secretLabel?<><label>{def.secretLabel}<input name="secret" type="password" autoComplete="new-password" placeholder={row.secretSet?"已保存，留空保留":"手动配置"} style={{width:"100%"}}/></label>
          {row.secretSet?<label><input type="checkbox" name="clearSecret"/> 清除已保存凭据</label>:null}</>:null}
        {def.secondarySecretLabel?<><label>{def.secondarySecretLabel}<input name="secondarySecret" type="password" autoComplete="new-password" placeholder={row.secondarySecretSet?"已保存，留空保留":"手动配置"} style={{width:"100%"}}/></label>
          {row.secondarySecretSet?<label><input type="checkbox" name="clearSecondarySecret"/> 清除第二项凭据</label>:null}</>:null}
        {row.id==="re0"?<>
          <Suspense fallback={null}><Re0OAuthNotice/></Suspense>
          <label>OpenAPI Client ID<input name="re0ClientId" defaultValue={row.re0ClientId??""} autoComplete="off" style={{width:"100%"}}/></label>
          <label>OAuth 回调地址<input name="re0RedirectUri" type="url" defaultValue={row.re0RedirectUri??""} placeholder={suggestedCallback||"https://your-host/api/re0/oauth/callback"} style={{width:"100%"}}/></label>
          <p className="panel-note">使用影巢签发的应用 Client ID 和 Secret，在影巢登记完全一致的回调地址（HTTPS 或本机 loopback）。保存并授权会启用影巢，打开官方授权页；Token 自动保存在服务器并在到期前续期。无须手填 Token。</p>
          <p className="panel-note">当前实例回调参考：{suggestedCallback||"请填写实际访问域名"}</p>
          <p className="panel-note">授权：{row.secondarySecretSet?(row.re0ExpiresAt&&row.re0ExpiresAt<=Date.now()?(row.re0RefreshSet?"待自动续期":"已过期，请重新授权"):"已绑定（可检查授权）"):"未绑定"}{row.re0Profile?" · "+row.re0Profile.nickname+(row.re0Profile.points!==null?" · 积分 "+row.re0Profile.points:"")+" · 上次查询 "+new Date(row.re0Profile.checkedAt).toLocaleString("zh-CN"):""}</p>
          <p className="panel-note">自动解锁积分上限：0（仅查询本人已解锁资源；不自动解锁其他资源，不自动签到）。</p>
          <div style={{display:"flex",gap:8,flexWrap:"wrap"}}>
            <button className="primary-button" type="submit" name="operation" value="authorize">保存并登录影巢授权</button>
            <button className="secondary-button" type="submit" name="operation" value="check" disabled={!row.enabled||!row.secondarySecretSet} formNoValidate>检查授权及积分</button>
            <button className="secondary-button" type="submit" name="operation" value="unlink" disabled={!row.secondarySecretSet} formNoValidate>解除绑定并关闭</button>
          </div>
        </>:null}
        {row.id==="nullbr"?<p className="panel-note">按任务 TMDB ID 查询 115 分享和磁力，受账号配额限制。</p>:null}
        {row.id==="gying"?<p className="panel-note">填写已安装 gying 插件并完成本人登录的自建 PanSou 地址。此入口仅请求 gying；普通 PanSou 的服务端插件配置仍由其管理员控制。</p>:null}
        <div style={{display:"flex",gap:8,flexWrap:"wrap"}}><button className="primary-button" type="submit" name="operation" value="save">保存</button>
          <button className="secondary-button" type="submit" name="operation" value="reset" formNoValidate>恢复作者默认值并关闭</button></div>
      </ExternalConfigForm>;
    })}
  </section>;
}
