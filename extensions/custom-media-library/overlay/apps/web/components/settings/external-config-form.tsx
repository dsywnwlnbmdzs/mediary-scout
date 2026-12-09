"use client";
import {useState,useTransition,type ReactNode,type FormEvent} from "react";
import {useRouter} from "next/navigation";
import type {ExternalSettingsResult} from "../../app/external-service-actions";
export function ExternalConfigForm({action,revision,children}:{action:(form:FormData)=>Promise<ExternalSettingsResult>;revision:string;children:ReactNode}){
  const router=useRouter();
  const [result,setResult]=useState<ExternalSettingsResult|null>(null);
  const [pending,start]=useTransition();
  function submit(event:FormEvent<HTMLFormElement>){
    event.preventDefault();
    if(pending)return;
    const form=event.currentTarget,data=new FormData(form);
    const submitter=(event.nativeEvent as SubmitEvent).submitter;
    if(submitter instanceof HTMLButtonElement&&submitter.name)data.set(submitter.name,submitter.value);
    setResult(null);
    start(async()=>{try{
      const res=await action(data);setResult(res);
      if(res.ok&&res.redirectTo){window.location.assign(res.redirectTo);return;}
      if(res.ok){form.querySelectorAll<HTMLInputElement>('input[type="password"]').forEach(x=>{x.value="";});router.refresh();}
    }catch{setResult({ok:false,message:"保存失败，请重试。"});}});
  }
  return <form onSubmit={submit} className="panel" style={{marginTop:12,padding:16,display:"grid",gap:9}} aria-busy={pending}>
    <fieldset key={revision} disabled={pending} style={{border:0,padding:0,margin:0,minWidth:0,display:"grid",gap:9}}>{children}</fieldset>
    {pending?<p role="status" className="panel-note">保存中…</p>:result?<p role={result.ok?"status":"alert"} className="panel-note" style={{color:result.ok?undefined:"var(--danger, #e5484d)"}}>{result.message}</p>:null}
  </form>;
}
