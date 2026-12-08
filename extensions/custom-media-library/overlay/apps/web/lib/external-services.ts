import {externalServiceSetting,parseExternalService,installExternalServiceReader,EXTERNAL_SERVICE_IDS,type ExternalServiceId} from "@media-track/workflow";
import {getWorkflowRepository} from "./workflow-runtime";

/** Global app_settings only, deliberately not account-scoped settings. */
export async function readInstanceExternalService(id:ExternalServiceId){
  return parseExternalService(id,await getWorkflowRepository().getSetting(externalServiceSetting(id)));
}
export function installInstanceExternalServices(){
  installExternalServiceReader(readInstanceExternalService);
}
export async function externalServiceAdminView(){
  return Promise.all(EXTERNAL_SERVICE_IDS.map(async id=>{
    const {secret,...config}=await readInstanceExternalService(id);
    return {id,...config,secretSet:Boolean(secret)};
  }));
}
