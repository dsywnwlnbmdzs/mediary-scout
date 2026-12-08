import {getCurrentAccountId} from "../../../../../lib/workflow-runtime";
import {artworkResponse} from "../../../../../lib/custom-media-library/artwork-cache";
export const runtime="nodejs";
type Context={params:Promise<{size:string;name:string}>};
async function handle(request:Request,context:Context){
  const account=await getCurrentAccountId();
  if(!account||account==="acct_unauthenticated")return new Response(null,{status:401,headers:{"Cache-Control":"no-store"}});
  const {size,name}=await context.params;
  return artworkResponse(request,size,name);
}
export const GET=handle;
export const HEAD=handle;
