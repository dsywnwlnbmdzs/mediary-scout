import {externalServiceSetting,parseExternalService,installExternalServiceReader,EXTERNAL_SERVICE_IDS,type ExternalServiceId,EXTERNAL_PROXY_SETTING,parseExternalProxy,installExternalProxyTransport,installRe0TokenResolver} from "@media-track/workflow";
import {Agent,ProxyAgent,type Dispatcher} from "undici";
import {getWorkflowRepository} from "./workflow-runtime";
import {resolveLiveRe0Config} from "./re0-oauth-server";

/** Global app_settings only, deliberately not account-scoped settings. */
export async function readInstanceExternalService(id:ExternalServiceId){
  return parseExternalService(id,await getWorkflowRepository().getSetting(externalServiceSetting(id)));
}
export function installInstanceExternalServices(){
  installExternalServiceReader(readInstanceExternalService);
  installExternalProxyTransport(readInstanceExternalProxy,dispatchExternalRequest);
  installRe0TokenResolver(resolveLiveRe0Config);
}
export async function externalServiceAdminView(){
  return Promise.all(EXTERNAL_SERVICE_IDS.map(async id=>{
    const {secret,secondarySecret,re0RefreshToken,...config}=await readInstanceExternalService(id);
    return {id,...config,secretSet:Boolean(secret),secondarySecretSet:Boolean(secondarySecret),re0RefreshSet:Boolean(re0RefreshToken)};
  }));
}

export async function readInstanceExternalProxy(){
  return parseExternalProxy(await getWorkflowRepository().getSetting(EXTERNAL_PROXY_SETTING));
}
export async function externalProxyAdminView(){
  const {password,...config}=await readInstanceExternalProxy();
  return {...config,passwordSet:Boolean(password)};
}
// Separate dispatcher for direct calls, even if legacy Docker proxy env
// installed a global dispatcher for cloud-drive playback and other core APIs.
type TransportState={direct:Agent;proxy?:{identity:string;agent:ProxyAgent}};
const globalState=globalThis as typeof globalThis&{__mediaryServiceAgents?:TransportState};
async function dispatchExternalRequest(proxy:Awaited<ReturnType<typeof readInstanceExternalProxy>>|null,input:Parameters<typeof fetch>[0],init:RequestInit,fetchImpl:typeof fetch):Promise<Response>{
  const state=globalState.__mediaryServiceAgents??={direct:new Agent()};
  let dispatcher:Dispatcher=state.direct;
  if(proxy){
    const identity=JSON.stringify(proxy);
    if(state.proxy?.identity!==identity){
      const old=state.proxy?.agent;
      const token=proxy.username?"Basic "+Buffer.from(proxy.username+":"+proxy.password).toString("base64"):undefined;
      state.proxy={identity,agent:new ProxyAgent({uri:proxy.endpoint,...(token?{token}:{})})};
      if(old)void old.close().catch(()=>undefined);
    }
    dispatcher=state.proxy.agent;
  }
  // The Node fetch implementation honors the per-request undici dispatcher.
  // No global mutation and no fallback to the direct agent on proxy errors.
  const options:RequestInit&{dispatcher:Dispatcher}={...init,dispatcher};
  return fetchImpl(input,options);
}
