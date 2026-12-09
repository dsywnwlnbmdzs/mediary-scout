"use client";
import {useSearchParams} from "next/navigation";
export function Re0OAuthNotice(){
  const status=useSearchParams().get("re0");
  const messages:Record<string,string>={linked:"影巢账号授权成功。",denied:"已取消影巢授权。",invalid:"授权已过期或校验失败，请重新发起授权。",failed:"影巢授权换取令牌失败，请检查应用配置和网络。"};
  const message=status&&Object.hasOwn(messages,status)?messages[status]:undefined;
  return message?<p role={status==="linked"?"status":"alert"} className="panel-note">{message}</p>:null;
}
