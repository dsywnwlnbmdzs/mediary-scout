import "server-only";
import { QuarkTvClient,parseQuarkTvCredential,withQuarkTvReads,type QuarkTvCredential } from "@media-track/workflow/quark-tv";
import type { ConnectedStorage,StorageExecutor,WorkflowRepository } from "@media-track/workflow";

const prefix="quark.tv.v1.";
const key=(storageId:string)=>prefix+storageId;
type Saved={providerUid:string;credential:QuarkTvCredential};
function parse(raw:string|null,drive:ConnectedStorage):Saved|null{
  if(!raw||raw==="disabled")return null;
  const saved=JSON.parse(raw) as Saved;
  if(saved.providerUid!==drive.providerUid)throw Error("QUARK_TV_BINDING_CHANGED");
  return {providerUid:saved.providerUid,credential:parseQuarkTvCredential(saved.credential)};
}
const refreshing=new Map<string,Promise<void>>();
/** No HTTP relay or third-party refresh by default. Administrator may
 * explicitly configure an authorized HTTPS exchange service in deployment. */
function makeClient(repo:WorkflowRepository,drive:ConnectedStorage,saved:Saved,initial:string):QuarkTvClient{
  let current=initial;
  const endpoint=process.env.QUARK_TV_TOKEN_ENDPOINT?.trim();
  return new QuarkTvClient({credential:saved.credential,...(endpoint?{tokenEndpoint:endpoint}:{}),
    onRefresh:async(_old,next)=>{
      const value=JSON.stringify({...saved,credential:next});
      if(!await repo.compareAndSetAccountSetting(drive.accountId,key(drive.id),current,value))throw Error("QUARK_TV_CREDENTIAL_CHANGED");
      current=value;
    }});
}
export function useQuarkTvReads(base:StorageExecutor,drive:ConnectedStorage,repo:WorkflowRepository):StorageExecutor{
  if(drive.provider!=="quark")return base;
  return withQuarkTvReads(base,async()=>{
    const raw=await repo.getAccountSetting(drive.accountId,key(drive.id));
    const saved=parse(raw,drive);
    return saved&&raw?makeClient(repo,drive,saved,raw):null;
  });
}
async function owned(repo:WorkflowRepository,accountId:string,storageId:string){
  const drive=(await repo.listConnectedStorages(accountId)).find(d=>d.id===storageId&&d.provider==="quark");
  if(!drive)throw Error("QUARK_TV_DRIVE_NOT_FOUND");
  return drive;
}
export async function quarkTvStatus(repo:WorkflowRepository,accountId:string,storageId:string){
  const drive=await owned(repo,accountId,storageId);
  return {enabled:Boolean(parse(await repo.getAccountSetting(accountId,key(storageId)),drive)),refreshConfigured:Boolean(process.env.QUARK_TV_TOKEN_ENDPOINT?.trim())};
}
export async function configureQuarkTv(repo:WorkflowRepository,accountId:string,storageId:string,raw:unknown){
  const drive=await owned(repo,accountId,storageId);
  if(raw===null){await repo.setAccountSetting(accountId,key(storageId),"disabled");return;}
  if(!drive.rootCid||drive.rootCid==="0")throw Error("QUARK_TV_PROVISION_FIRST");
  const credential=parseQuarkTvCredential(raw);
  // Validate same account by the existing unique provisioned root directory ID.
  // A TV token for a different drive must not be attached to this cookie account.
  const client=new QuarkTvClient({credential});
  const root=await client.list("0");
  if(!root.directories.some(d=>d.id===drive.rootCid))throw Error("QUARK_TV_ACCOUNT_MISMATCH");
  await repo.setAccountSetting(accountId,key(storageId),JSON.stringify({providerUid:drive.providerUid,credential}));
}
