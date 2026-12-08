import {connection} from "next/server";
import {EXTERNAL_SERVICE_DEFAULTS} from "@media-track/workflow";
import {resolveCurrentIsOwner} from "../../lib/settings-attention-server";
import {externalServiceAdminView} from "../../lib/external-services";
import {saveExternalServiceAction} from "../../app/external-service-actions";
import {isDemoMode} from "../../lib/demo-mode";

export async function ExternalServicesSection(){
  await connection();
  if(isDemoMode()||!(await resolveCurrentIsOwner()))return null;
  const rows=await externalServiceAdminView();
  return <section className="panel" style={{maxWidth:800}}>
    <h2>第三方服务与隐私</h2>
    <p className="panel-note">所有可选外部服务默认关闭，管理员逐项授权。保存地址与恢复作者默认值均不进行联网测试。改变地址会清除旧凭据，恢复默认会同时关闭该服务。已绑定网盘的扫描和播放不受这些开关限制。</p>
    {rows.map(row=>{
      const def:{label:string;endpoint:string;secretLabel?:string;model?:string}=EXTERNAL_SERVICE_DEFAULTS[row.id];
      return <form key={row.id+JSON.stringify(row)} action={saveExternalServiceAction} className="panel" style={{marginTop:12,padding:16,display:"grid",gap:9}}>
        <input type="hidden" name="service" value={row.id}/>
        <div style={{display:"flex",justifyContent:"space-between",gap:8,alignItems:"center",flexWrap:"wrap"}}><strong>{def.label}</strong>
          <span>{row.enabled?"已授权":"已关闭"}</span></div>
        <label><input type="checkbox" name="enabled" defaultChecked={row.enabled}/> 启用此服务</label>
        {row.id!=="mediaRefresh"?<label>API 地址<input name="endpoint" type="url" defaultValue={row.endpoint} placeholder={def.endpoint||"https://..."} style={{width:"100%"}}/></label>:<p className="panel-note">启用后使用「巡检与通知」中的原有服务器地址和令牌。</p>}
        {def.model!==undefined?<label>模型名称<input name="model" defaultValue={row.model} style={{width:"100%"}}/></label>:null}
        {def.secretLabel?<><label>{def.secretLabel}<input name="secret" type="password" autoComplete="new-password" placeholder={row.secretSet?"已保存，留空保留":"手动配置"} style={{width:"100%"}}/></label>
          {row.secretSet?<label><input type="checkbox" name="clearSecret"/> 清除已保存凭据</label>:null}</>:null}
        <div style={{display:"flex",gap:8,flexWrap:"wrap"}}><button className="primary-button" type="submit" name="operation" value="save">保存</button>
          <button className="secondary-button" type="submit" name="operation" value="reset" formNoValidate>恢复作者默认值并关闭</button></div>
      </form>;
    })}
  </section>;
}
