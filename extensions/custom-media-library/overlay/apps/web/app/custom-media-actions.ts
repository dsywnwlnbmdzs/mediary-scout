"use server";
import { revalidatePath } from "next/cache";
import { assertNotDemo } from "../lib/demo-mode";
import { requireAuthenticatedAccountId } from "../lib/workflow-runtime";
import { startCustomMediaScan, setCustomMediaSchedule } from "../lib/custom-media-library/service";

export async function startCustomMediaScanAction(storageId:string):Promise<{ok:boolean;message:string}> {
  assertNotDemo();
  const accountId=await requireAuthenticatedAccountId();
  if(typeof storageId!=="string" || storageId.length>256) return {ok:false,message:"无效网盘。"};
  try {
    const result=await startCustomMediaScan(accountId,storageId);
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
