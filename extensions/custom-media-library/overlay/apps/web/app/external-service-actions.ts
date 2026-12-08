"use server";
import {revalidatePath} from "next/cache";
import {editExternalService,externalServiceSetting,isExternalServiceId} from "@media-track/workflow";
import {resolveCurrentIsOwner} from "../lib/settings-attention-server";
import {isDemoMode} from "../lib/demo-mode";
import {getWorkflowRepository} from "../lib/workflow-runtime";
import {readInstanceExternalService} from "../lib/external-services";

export async function saveExternalServiceAction(form:FormData):Promise<void>{
  if(isDemoMode()||!(await resolveCurrentIsOwner()))throw Error("只有管理员可以管理第三方服务");
  const id=form.get("service");
  if(!isExternalServiceId(id))throw Error("未知服务");
  const prior=await readInstanceExternalService(id);
  const next=editExternalService(id,prior,{
    enabled:form.get("enabled")==="on",
    endpoint:String(form.get("endpoint")??prior.endpoint),
    secret:String(form.get("secret")??""),
    model:String(form.get("model")??prior.model),
    clearSecret:form.get("clearSecret")==="on",
    reset:form.get("operation")==="reset",
  });
  await getWorkflowRepository().setSetting(externalServiceSetting(id),JSON.stringify(next));
  revalidatePath("/settings");
}
