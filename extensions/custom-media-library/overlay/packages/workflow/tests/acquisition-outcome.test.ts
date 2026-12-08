import {describe,expect,it} from "vitest";
import {unconfirmedAcquisitionOutcome} from "../src/notification-report.js";
import type {TransferAttempt,ResourceSnapshot} from "../src/domain.js";

const attempt=(count:number,fate?:TransferAttempt["fate"]):TransferAttempt=>({
  id:"t",workflowRunId:"r",candidateId:"c",status:"succeeded",providerMessage:"",
  materializedFileIds:Array.from({length:count},(_,i)=>String(i)),
  ...(fate?{fate}:{}),
});
const snapshot=(n:number)=>({candidates:Array.from({length:n},()=>({}))}) as ResourceSnapshot;
describe("truthful acquisition result",()=>{
  it("reports materialization even when all files were discarded",()=>{
    const report=unconfirmedAcquisitionOutcome([attempt(162,{kept:0,thrownAway:162}),attempt(8,{kept:0,thrownAway:8})],[snapshot(404),snapshot(1412)]);
    expect(report).toEqual({status:"failed",acquisitionIssue:"transferred_unconfirmed",lines:["转存返回 170 个文件 · 未确认入库","170 个文件被丢弃或列为清理对象"]});
  });
  it("distinguishes retained staging from admitted files",()=>{
    expect(unconfirmedAcquisitionOutcome([attempt(170,{kept:0,thrownAway:0,pendingReview:170})],[])?.lines).toEqual(["转存返回 170 个文件 · 未确认入库","170 个暂存文件已保留待核验"]);
  });
  it("does not confuse an unselected search with a search that returned nothing",()=>{
    expect(unconfirmedAcquisitionOutcome([], [snapshot(5)])?.lines[0]).toContain("5 条候选");
    expect(unconfirmedAcquisitionOutcome([attempt(0)],[])?.lines[0]).toContain("已尝试转存");
    expect(unconfirmedAcquisitionOutcome([], [snapshot(0)])).toBeUndefined();
  });
});