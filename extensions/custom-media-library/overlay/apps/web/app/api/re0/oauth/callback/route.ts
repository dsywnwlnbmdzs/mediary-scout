import { connection, type NextRequest, NextResponse } from "next/server";
import { completeRe0Authorization, RE0_STATE_COOKIE } from "../../../../../lib/re0-oauth-server";

export async function GET(request:NextRequest){
  await connection();
  const params=request.nextUrl.searchParams;
  let result:"linked"|"denied"|"invalid"|"failed"="failed";
  try{result=await completeRe0Authorization({state:params.get("state")??"",cookie:request.cookies.get(RE0_STATE_COOKIE)?.value??"",code:params.get("code")??"",denied:params.has("error")});}catch{}
  const response=new NextResponse(null,{status:303,headers:{Location:"/settings?tab=privacy&re0="+result,"Cache-Control":"no-store","Referrer-Policy":"no-referrer"}});
  response.cookies.set(RE0_STATE_COOKIE,"",{httpOnly:true,sameSite:"lax",path:"/api/re0/oauth/callback",maxAge:0});
  return response;
}
