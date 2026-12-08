import {describe,expect,it} from "vitest";
import {TaskSandbox} from "../src/acquisition-v2/sandbox.js";
import {FakeResourceProviderV2} from "../src/acquisition-v2/fake-provider.js";
import {Storage115Simulator} from "../src/acquisition-v2/storage-115-simulator.js";
async function setup(){
  const provider=new FakeResourceProviderV2({results:{show:[{id:"pack",title:"Show"}]}});
  const storage=new Storage115Simulator({packs:{pack:{files:[{path:"Show/E01.mkv",sizeBytes:100},{path:"Show/E02.mkv",sizeBytes:100}]}}});
  const staging=await storage.createDirectory({name:"staging",parentId:"root"});
  const season=await storage.createDirectory({name:"Season 1",parentId:"root"});
  const sandbox=new TaskSandbox({provider,storage,stagingDirectoryId:staging,targetSeasonDirectoryIds:{1:season},need:["S01E01","S01E02"],preserveUnconfirmedStaging:true});
  const snapshotId=(await sandbox.searchResources("show")).snapshot!.id;
  const result=await sandbox.transferCandidate({snapshotId,candidateId:"pack"});
  return {sandbox,result};
}
describe("automatic TV staging review",()=>{
  it("retains successfully transferred files when zero episodes were confirmed",async()=>{
    const {sandbox,result}=await setup();
    const ids=result.staging.map(file=>file.id);
    await expect(sandbox.deleteFiles({directory:"staging",fileIds:ids})).rejects.toThrow("SANDBOX_STAGING_REVIEW_REQUIRED");
    await expect(sandbox.discardStaging()).rejects.toThrow("SANDBOX_STAGING_REVIEW_REQUIRED");
    expect(await sandbox.declareFinish()).toMatchObject({coverageMet:false,obtained:[],pendingReview:2});
    expect(sandbox.unmovedStagingFileIds().sort()).toEqual(ids.sort());
    expect(sandbox.materializedFate("pack")).toEqual({kept:0,thrownAway:0,pendingReview:2});
    expect(sandbox.materializedNamesOf(result.attempt.materializedFileIds)).toEqual(result.staging.map(file=>file.path));
    expect(await sandbox.inspectStaging()).toHaveLength(2);
  });
  it("permits normal cleanup after full confirmed coverage",async()=>{
    const {sandbox,result}=await setup();
    await sandbox.moveToSeason({moves:[{season:1,fileIds:result.staging.map(file=>file.id)}]});
    await sandbox.markObtained({codes:["S01E01","S01E02"]});
    await sandbox.discardStaging();
    expect(sandbox.pendingReviewFileIds()).toEqual([]);
    expect(sandbox.materializedFate("pack")).toEqual({kept:2,thrownAway:0});
  });
});
