"use server";
import { revalidatePath } from "next/cache";
import { assertNotDemo } from "../lib/demo-mode";
import { requireAuthenticatedAccountId } from "../lib/workflow-runtime";
import { startCustomMediaScan, setCustomMediaSchedule, getCustomMediaReview, searchCustomMediaMatches, manuallyMatchCustomMedia, type CustomReviewFilter, type CustomManualMatchInput } from "../lib/custom-media-library/service";
import type { MediaType } from "@media-track/workflow";

export async function startCustomMediaScanAction(storageId:string,mode:"scan"|"rematch"="scan"):Promise<{ok:boolean;message:string}> {
  assertNotDemo();
  const accountId=await requireAuthenticatedAccountId();
  if(typeof storageId!=="string" || storageId.length>256 || !["scan","rematch"].includes(mode)) return {ok:false,message:"无效网盘。"};
  try {
    const result=await startCustomMediaScan(accountId,storageId,mode);
    revalidatePath("/settings");
    return result;
  } catch {
    return {ok:false,message:"无法开始扫描，请检查数据库与网盘连接。"};
  }
}

export async function setCustomMediaScheduleAction(storageId:string,enabled:boolean,intervalMinutes:number):Promise<{ok:boolean;message:string}> {
  assertNotDemo();
  const accountId=await requireAuthenticatedAccountId();
  if(typeof storageId!=="string"||typeof enabled!=="boolean"||!Number.isSafeInteger(intervalMinutes))return {ok:false,message:"无效设置。"};
  try {
    await setCustomMediaSchedule(accountId,storageId,enabled,intervalMinutes);
    revalidatePath("/settings");
    return {ok:true,message:"扫描计划已保存。"};
  }catch{return {ok:false,message:"无法保存扫描计划（间隔须为15–1440分钟）。"};}
}

export async function getCustomMediaReviewAction(storageId:string,filter:CustomReviewFilter,page:number,query:string) {
  assertNotDemo();
  const accountId=await requireAuthenticatedAccountId();
  if(typeof storageId!=="string"||storageId.length>256||!["all","pending","matched"].includes(filter)||!Number.isSafeInteger(page)||page<0||typeof query!=="string"||query.length>160)throw Error("无效筛选条件。");
  return getCustomMediaReview(accountId,storageId,filter,page,query);
}
export async function searchCustomMediaMatchesAction(type:MediaType,query:string) {
  assertNotDemo();
  const accountId=await requireAuthenticatedAccountId();
  if(!["movie","tv","anime"].includes(type)||typeof query!=="string"||!query.trim()||query.length>160)throw Error("无效搜索条件。");
  return searchCustomMediaMatches(accountId,type,query.trim());
}
export async function manuallyMatchCustomMediaAction(input:CustomManualMatchInput):Promise<{ok:boolean;message:string}> {
  assertNotDemo();
  const accountId=await requireAuthenticatedAccountId();
  if(!input||[input.storageId,input.directoryId,input.fileId].some(s=>typeof s!=="string"||!s||s.length>256)||
    !Number.isSafeInteger(input.tmdbId)||input.tmdbId<1||
    (input.seasonNumber!==null&&!Number.isSafeInteger(input.seasonNumber))||
    (input.episodeNumber!==null&&!Number.isSafeInteger(input.episodeNumber)))return {ok:false,message:"无效匹配参数。"};
  const result=await manuallyMatchCustomMedia(accountId,input);
  if(result.ok){revalidatePath("/settings");revalidatePath("/");revalidatePath("/show/[tmdbId]","page");}
  return result;
}
