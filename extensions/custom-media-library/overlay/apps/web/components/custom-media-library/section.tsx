import {connection} from "next/server";
import {requireAuthenticatedAccountId} from "../../lib/workflow-runtime";
import {getCustomMediaStatus} from "../../lib/custom-media-library/service";
import {CustomMediaPanel} from "./panel";
export async function CustomMediaSection() {
  await connection();
  if(!process.env.MEDIA_TRACK_POSTGRES_URL) return null;
  try {
    const accountId=await requireAuthenticatedAccountId();
    return <CustomMediaPanel drives={await getCustomMediaStatus(accountId)}/>;
  } catch {
    return <section className="panel"><h2 className="panel-title">自有媒体库</h2><p className="panel-note">暂时无法读取扫描状态。</p></section>;
  }
}
