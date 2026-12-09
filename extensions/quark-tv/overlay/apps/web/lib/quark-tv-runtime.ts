// Server runtime only; do not import from browser components.
import {randomUUID} from "node:crypto";
import { QuarkTvClient,QuarkTvLogin,QUARK_TV_EXTSCREEN_ENDPOINT,parseQuarkTvCredential,withQuarkTvReads,type QuarkTvCredential } from "@media-track/workflow/quark-tv";
import type { ConnectedStorage,StorageExecutor,WorkflowRepository,DriveDownloadLinkCache,VirtualEmbyCatalogCache,DriveDirectoryTreeCache } from "@media-track/workflow";

// Invalidate the existing process-wide Emby caches without importing its runtime cycle.
function invalidatePlayback(storage:ConnectedStorage){
  const caches=globalThis as typeof globalThis & {__mediaryDownloadLinkCache?:DriveDownloadLinkCache;__mediaryCatalogCache?:VirtualEmbyCatalogCache;__mediaryDirectoryTreeCache?:DriveDirectoryTreeCache};
  caches.__mediaryDownloadLinkCache?.invalidateStorage(storage.id);
  caches.__mediaryCatalogCache?.invalidate(storage.accountId);
  caches.__mediaryDirectoryTreeCache?.clear();
}

const prefix="quark.tv.v1.";
const key=(storageId:string)=>prefix+storageId;
type Relay="none"|"configured"|"extscreen";
type Saved={providerUid:string;credential:QuarkTvCredential;relay:Relay};
function parse(raw:string|null,drive:ConnectedStorage):Saved|null{
  if(!raw||raw==="disabled")return null;
  const saved=JSON.parse(raw) as Saved;
  if(saved.providerUid!==drive.providerUid)throw Error("QUARK_TV_BINDING_CHANGED");
  // Patch 11 had no per-drive authorization for third-party renewal.
  const relay=saved.relay==="configured"||saved.relay==="extscreen"?saved.relay:"none";
  return {providerUid:saved.providerUid,credential:parseQuarkTvCredential(saved.credential),relay};
}
function configuredEndpoint(){
  const value=process.env.QUARK_TV_TOKEN_ENDPOINT?.trim();
  if(!value)return undefined;
  try{const u=new URL(value);if(u.protocol==="https:"&&!u.username&&!u.password&&!u.search&&!u.hash)return u.toString();}catch{}
  return undefined;
}
function relayOptions(relay:Relay):{tokenEndpoint?:string;allowLegacyHttp?:boolean}{
  if(relay==="extscreen")return {tokenEndpoint:QUARK_TV_EXTSCREEN_ENDPOINT,allowLegacyHttp:true};
  if(relay==="configured"){
    const endpoint=configuredEndpoint();
    if(endpoint)return {tokenEndpoint:endpoint};
  }
  return {};
}
export function parseQuarkTvRelay(raw:unknown,consent:unknown):Relay{
  if(raw===undefined||raw==="none")return "none";
  if(raw==="configured"&&consent===true&&configuredEndpoint())return raw;
  if(raw==="extscreen"&&consent===true)return raw;
  throw Error("QUARK_TV_RELAY_CONSENT_REQUIRED");
}
type Entry={raw:string;endpoint:string|undefined;client:QuarkTvClient};
const clients=new Map<string,Entry>();
const identity=(drive:ConnectedStorage)=>JSON.stringify([drive.accountId,drive.id,drive.providerUid]);
const sessionKey=(accountId:string,storageId:string)=>JSON.stringify([accountId,storageId]);
type Pending={id:string;drive:ConnectedStorage;previous:string|null;relay:Relay;login:QuarkTvLogin;expiresAt:number;busy:boolean;nextPoll:number;completed?:boolean};
const pending=new Map<string,Pending>();
const TTL=3*60*1000;
function sweep(){for(const [k,s] of pending)if(s.expiresAt<=Date.now())pending.delete(k);}
function makeClient(repo:WorkflowRepository,drive:ConnectedStorage,saved:Saved,initial:string):QuarkTvClient{
  let current=initial;
  const options=relayOptions(saved.relay),endpoint=options.tokenEndpoint;
  const id=identity(drive),old=clients.get(id);
  if(old?.raw===initial&&old.endpoint===endpoint)return old.client;
  const client=new QuarkTvClient({credential:saved.credential,...options,
    beforeRefresh:async()=>{
      // An already constructed read executor must not send credentials to a
      // relay after this drive's opt-in or binding has been revoked.
      const active=await owned(repo,drive.accountId,drive.id);
      if(!sameDrive(active,drive)||await repo.getAccountSetting(drive.accountId,key(drive.id))!==current||relayOptions(saved.relay).tokenEndpoint!==endpoint)throw Error("QUARK_TV_CREDENTIAL_CHANGED");
    },
    onRefresh:async(_old,next)=>{
      const value=JSON.stringify({...saved,credential:next});
      if(!await repo.compareAndSetAccountSetting(drive.accountId,key(drive.id),current,value))throw Error("QUARK_TV_CREDENTIAL_CHANGED");
      current=value;
      const entry=clients.get(id);
      if(entry?.client===client)entry.raw=value;
    }});
  if(clients.size>=32)clients.delete(clients.keys().next().value!);
  clients.set(id,{raw:initial,endpoint,client});
  return client;
}
export function useQuarkTvReads(base:StorageExecutor,drive:ConnectedStorage,getRepo:()=>WorkflowRepository):StorageExecutor{
  if(drive.provider!=="quark")return base;
  return withQuarkTvReads(base,async()=>{
    const repo=getRepo();
    const raw=await repo.getAccountSetting(drive.accountId,key(drive.id));
    const saved=parse(raw,drive);
    return saved&&raw?makeClient(repo,drive,saved,raw):null;
  });
}
async function owned(repo:WorkflowRepository,accountId:string,storageId:string){
  const drive=(await repo.listConnectedStorages(accountId)).find(d=>d.id===storageId&&d.provider==="quark"&&d.status==="active");
  if(!drive)throw Error("QUARK_TV_DRIVE_NOT_FOUND");
  return drive;
}
function requireProvisioned(drive:ConnectedStorage){
  if(!drive.rootCid||drive.rootCid==="0")throw Error("QUARK_TV_PROVISION_FIRST");
}
function sameDrive(a:ConnectedStorage,b:ConnectedStorage){return a.providerUid===b.providerUid&&a.rootCid===b.rootCid;}
async function saveAuthorized(repo:WorkflowRepository,drive:ConnectedStorage,previous:string|null,credential:QuarkTvCredential,relay:Relay,guard=()=>{}){
  requireProvisioned(drive);
  // Validate the TV login belongs to the already-authorized Web drive.
  const client=new QuarkTvClient({credential});
  const root=await client.list("0");
  if(!root.directories.some(d=>d.id===drive.rootCid))throw Error("QUARK_TV_ACCOUNT_MISMATCH");
  const currentDrive=await owned(repo,drive.accountId,drive.id);
  if(!sameDrive(currentDrive,drive))throw Error("QUARK_TV_BINDING_CHANGED");
  guard();
  const value=JSON.stringify({providerUid:drive.providerUid,credential,relay});
  // Always compare the baseline, even if a repeated manual import is identical.
  if(previous!==value){if(!await repo.compareAndSetAccountSetting(drive.accountId,key(drive.id),previous,value))throw Error("QUARK_TV_CREDENTIAL_CHANGED");}
  else if(await repo.getAccountSetting(drive.accountId,key(drive.id))!==previous)throw Error("QUARK_TV_CREDENTIAL_CHANGED");
  clients.delete(identity(drive));
  invalidatePlayback(drive);
}
export async function quarkTvStatus(repo:WorkflowRepository,accountId:string,storageId:string){
  const drive=await owned(repo,accountId,storageId);
  const saved=parse(await repo.getAccountSetting(accountId,key(storageId)),drive);
  return {enabled:Boolean(saved),relay:saved?.relay??"none",refreshConfigured:Boolean(saved?.credential.refreshToken&&relayOptions(saved.relay).tokenEndpoint),configuredAvailable:Boolean(configuredEndpoint())};
}
export async function configureQuarkTv(repo:WorkflowRepository,accountId:string,storageId:string,raw:unknown,relay:Relay="none"){
  const drive=await owned(repo,accountId,storageId);
  if(raw===null){
    pending.delete(sessionKey(accountId,storageId));
    await repo.setAccountSetting(accountId,key(storageId),"disabled");clients.delete(identity(drive));invalidatePlayback(drive);return;
  }
  requireProvisioned(drive);
  const previous=await repo.getAccountSetting(accountId,key(storageId));
  await saveAuthorized(repo,drive,previous,parseQuarkTvCredential(raw),relay);
  pending.delete(sessionKey(accountId,storageId));
}
export async function setQuarkTvRelay(repo:WorkflowRepository,accountId:string,storageId:string,relay:Relay){
  const drive=await owned(repo,accountId,storageId),previous=await repo.getAccountSetting(accountId,key(storageId)),saved=parse(previous,drive);
  if(!saved)throw Error("QUARK_TV_NOT_ENABLED");
  const value=JSON.stringify({...saved,relay});
  if(previous!==value&&!await repo.compareAndSetAccountSetting(accountId,key(storageId),previous,value))throw Error("QUARK_TV_CREDENTIAL_CHANGED");
  clients.delete(identity(drive));pending.delete(sessionKey(accountId,storageId));
}
export async function startQuarkTvLogin(repo:WorkflowRepository,accountId:string,storageId:string,relay:Relay){
  const drive=await owned(repo,accountId,storageId);requireProvisioned(drive);
  const options=relayOptions(relay);
  if(!options.tokenEndpoint)throw Error("QUARK_TV_RELAY_CONSENT_REQUIRED");
  const previous=await repo.getAccountSetting(accountId,key(storageId)),k=sessionKey(accountId,storageId);
  sweep();
  if(pending.size>=32&&!pending.has(k))throw Error("QUARK_TV_LOGIN_BUSY");
  const s:Pending={id:randomUUID(),drive,previous,relay,login:new QuarkTvLogin({tokenEndpoint:options.tokenEndpoint,...(options.allowLegacyHttp?{allowLegacyHttp:true}:{})}),expiresAt:Date.now()+TTL,busy:true,nextPoll:0};
  pending.set(k,s);
  try{
    const qr=await s.login.start();
    if(pending.get(k)!==s||s.expiresAt<=Date.now())throw Error("QUARK_TV_LOGIN_EXPIRED");
    s.expiresAt=Date.now()+TTL;
    s.busy=false;return {id:s.id,qr,expiresAt:s.expiresAt,expiresInMs:TTL};
  }catch(error){if(pending.get(k)===s)pending.delete(k);throw error;}
}
export async function pollQuarkTvLogin(repo:WorkflowRepository,accountId:string,storageId:string,id:string){
  sweep();
  const k=sessionKey(accountId,storageId),s=pending.get(k);
  if(!s||s.id!==id)throw Error("QUARK_TV_LOGIN_EXPIRED");
  if(s.completed)return {loggedIn:true};
  if(s.busy||s.nextPoll>Date.now())return {loggedIn:false};
  s.busy=true;s.nextPoll=Date.now()+2000;
  const guard=()=>{if(pending.get(k)!==s||s.expiresAt<=Date.now())throw Error("QUARK_TV_LOGIN_EXPIRED");};
  try{
    const current=await owned(repo,accountId,storageId);
    if(!sameDrive(current,s.drive)||await repo.getAccountSetting(accountId,key(storageId))!==s.previous)throw Error("QUARK_TV_BINDING_CHANGED");
    guard();
    let credential:QuarkTvCredential|null;
    try{credential=await s.login.poll(guard);}
    catch(error){
      if(error instanceof Error&&error.message==="QUARK_TV_POLL_RETRY"){
        guard();return {loggedIn:false,retrying:true};
      }
      if(error instanceof Error&&["QUARK_TV_LOGIN_EXPIRED","QUARK_TV_POLL_REJECTED"].includes(error.message))throw error;
      throw Error("QUARK_TV_LOGIN_EXCHANGE_FAILED");
    }
    if(!credential)return {loggedIn:false};
    guard();
    try{await saveAuthorized(repo,s.drive,s.previous,credential,s.relay,guard);}
    catch(error){
      if(error instanceof Error&&["QUARK_TV_ACCOUNT_MISMATCH","QUARK_TV_BINDING_CHANGED","QUARK_TV_CREDENTIAL_CHANGED","QUARK_TV_LOGIN_EXPIRED"].includes(error.message))throw error;
      throw Error("QUARK_TV_LOGIN_VALIDATION_FAILED");
    }
    // Retain a successful acknowledgement until expiry so a dropped browser
    // response can be recovered without exchanging the authorization code again.
    s.completed=true;
    return {loggedIn:true};
  }catch(error){if(pending.get(k)===s)pending.delete(k);throw error;}
  finally{s.busy=false;}
}
export function cancelQuarkTvLogin(accountId:string,storageId:string,id:string){
  const k=sessionKey(accountId,storageId);
  if(pending.get(k)?.id===id)pending.delete(k);
}
