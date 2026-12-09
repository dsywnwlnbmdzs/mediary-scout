import { NextResponse,type NextRequest } from "next/server";
import { requireAuthenticatedAccountId,getWorkflowRepository } from "../../../../lib/workflow-runtime";
import { configureQuarkTv,quarkTvStatus } from "../../../../lib/quark-tv-runtime";
export async function GET(request:NextRequest){
  try{
    const accountId=await requireAuthenticatedAccountId(),storageId=request.nextUrl.searchParams.get("storageId")??"";
    const result=await quarkTvStatus(getWorkflowRepository(),accountId,storageId);
    return NextResponse.json(result,{headers:{"Cache-Control":"no-store"}});
  }catch{return NextResponse.json({error:"无法读取夸克 TV 设置"},{status:403});}
}
export async function POST(request:NextRequest){
  const origin=request.headers.get("origin");
  if(origin&&origin!==request.nextUrl.origin)return NextResponse.json({error:"请求来源不匹配"},{status:403});
  if(!request.headers.get("content-type")?.startsWith("application/json"))return NextResponse.json({error:"无效请求"},{status:415});
  try{
    const accountId=await requireAuthenticatedAccountId();
    const raw=await request.text();
    if(Buffer.byteLength(raw)>24000)return NextResponse.json({error:"请求过大"},{status:413});
    const body=JSON.parse(raw) as {storageId?:unknown;credential?:unknown};
    if(typeof body.storageId!=="string"||body.storageId.length>256||!("credential" in body))return NextResponse.json({error:"无效请求"},{status:400});
    await configureQuarkTv(getWorkflowRepository(),accountId,body.storageId,body.credential);
    return NextResponse.json({ok:true});
  }catch(error){
    const code=error instanceof Error?error.message:"";
    const message=code==="QUARK_TV_ACCOUNT_MISMATCH"?"TV 登录账号与已绑定的夸克网盘不一致。":code==="QUARK_TV_PROVISION_FIRST"?"请先连接夸克并完成媒体目录初始化。":"TV 凭据验证失败，未保存或覆盖原配置。";
    return NextResponse.json({error:message},{status:400});
  }
}
