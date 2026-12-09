import { cookies, headers } from "next/headers";
import { createRe0Authorization, externalServiceSetting, parseExternalService, re0ApplicationReady, re0NeedsRefresh, re0WithoutTokens, re0WithTokens, requestRe0Profile, requestRe0Tokens, validRe0State, type ExternalServiceConfig } from "@media-track/workflow";
import { getCurrentAccountId, getWorkflowRepository } from "./workflow-runtime";
import { resolveCurrentIsOwner } from "./settings-attention-server";
import { resolveRequestOriginOrNull } from "./request-origin";
import { isDemoMode } from "./demo-mode";

const PENDING="external_service_re0_oauth_pending";
export const RE0_STATE_COOKIE="mt_re0_oauth_state";
const globalLock=globalThis as typeof globalThis&{__mediaryRe0Lock?:Promise<void>};
// All mutations including refresh, admin saves and callback consumption
// are serialized inside the single web/worker process.
export async function withRe0Lock<T>(fn:()=>Promise<T>):Promise<T>{
  const prior=globalLock.__mediaryRe0Lock??Promise.resolve();
  let release!:()=>void;
  const held=new Promise<void>(resolve=>{release=resolve;});
  globalLock.__mediaryRe0Lock=prior.catch(()=>undefined).then(()=>held);
  await prior.catch(()=>undefined);
  try{return await fn();}finally{release();}
}
const read=async()=>parseExternalService("re0",await getWorkflowRepository().getSetting(externalServiceSetting("re0")));
export async function writeRe0Config(cfg:ExternalServiceConfig){await getWorkflowRepository().setSetting(externalServiceSetting("re0"),JSON.stringify(cfg));}
export async function clearRe0Pending(){await getWorkflowRepository().setSetting(PENDING,"");}
async function owner(){return !isDemoMode()&&await resolveCurrentIsOwner();}

async function freshUnlocked(force=false,previousToken?:string):Promise<ExternalServiceConfig|undefined>{
  const cfg=await read();
  if(!cfg.enabled||!cfg.secret||!cfg.secondarySecret)return undefined;
  if(force&&previousToken&&cfg.secondarySecret!==previousToken&&!re0NeedsRefresh(cfg))return cfg;
  if(!force&&!re0NeedsRefresh(cfg))return cfg;
  if(!cfg.re0RefreshToken||!re0ApplicationReady(cfg))return undefined;
  const refreshed=await requestRe0Tokens(cfg,{refreshToken:cfg.re0RefreshToken});
  const updated=re0WithTokens(cfg,refreshed,true);
  await writeRe0Config(updated);
  return updated;
}
export async function resolveLiveRe0Config(force=false,previousToken?:string):Promise<ExternalServiceConfig|undefined>{
  try{return await withRe0Lock(()=>freshUnlocked(force,previousToken));}catch{return undefined;}
}
// Called under withRe0Lock by the authenticated owner action.
export async function beginRe0Authorization(cfg:ExternalServiceConfig):Promise<string>{
  if(!(await owner()))throw Error("RE0_OWNER_REQUIRED");
  const origin=resolveRequestOriginOrNull(await headers());
  if(!cfg.re0RedirectUri||!origin||new URL(cfg.re0RedirectUri).origin!==origin)throw Error("RE0_CALLBACK_ORIGIN_MISMATCH");
  const {state,pending,url}=createRe0Authorization(cfg,await getCurrentAccountId());
  await getWorkflowRepository().setSetting(PENDING,JSON.stringify(pending));
  (await cookies()).set(RE0_STATE_COOKIE,state,{httpOnly:true,secure:origin.startsWith("https:"),sameSite:"lax",path:"/api/re0/oauth/callback",maxAge:600});
  return url;
}
export async function completeRe0Authorization(input:{state:string;cookie:string;code:string;denied:boolean}):Promise<"linked"|"denied"|"invalid"|"failed">{
  if(!(await owner()))return "invalid";
  return withRe0Lock(async()=>{
    const cfg=await read();
    let pending:unknown;
    try{pending=JSON.parse(await getWorkflowRepository().getSetting(PENDING)??"null");}catch{return "invalid";}
    if(!validRe0State(pending,input.state,input.cookie,await getCurrentAccountId(),cfg))return "invalid";
    const origin=resolveRequestOriginOrNull(await headers());
    if(!origin||new URL(cfg.re0RedirectUri!).origin!==origin)return "invalid";
    await clearRe0Pending();
    if(input.denied)return "denied";
    if(!input.code||input.code.length>8192)return "invalid";
    try{
      const tokens=await requestRe0Tokens(cfg,{code:input.code});
      let next=re0WithTokens(cfg,tokens);
      // Persist successful token exchange even if optional profile fetch fails.
      await writeRe0Config(next);
      try{next={...next,re0Profile:await requestRe0Profile(next)};await writeRe0Config(next);}catch{}
      return "linked";
    }catch{return "failed";}
  });
}
export async function unlinkRe0Account():Promise<void>{
  const cfg=await read();
  await clearRe0Pending();
  await writeRe0Config({...re0WithoutTokens(cfg),enabled:false});
}
export async function checkRe0Account():Promise<boolean>{
  const cfg=await freshUnlocked();
  if(!cfg)return false;
  try{await writeRe0Config({...cfg,re0Profile:await requestRe0Profile(cfg)});return true;}
  catch(e){
    if(!(e instanceof Error)||e.message!=="RE0_PROFILE_HTTP_401")return false;
    const refreshed=await freshUnlocked(true,cfg.secondarySecret);
    if(!refreshed)return false;
    await writeRe0Config({...refreshed,re0Profile:await requestRe0Profile(refreshed)});
    return true;
  }
}
