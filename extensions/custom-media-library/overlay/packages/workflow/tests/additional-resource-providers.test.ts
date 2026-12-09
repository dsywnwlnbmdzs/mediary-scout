import { afterEach, describe, expect, it, vi } from "vitest";
import { MetadataResourceProvider, additionalResourceSources } from "../src/additional-resource-providers.js";
import { editExternalService, externalServiceDefault, installExternalServiceReader, parseExternalService, uninstallExternalServiceReaderForTests } from "../src/external-services.js";
afterEach(uninstallExternalServiceReaderForTests);
describe("additional resource sources", () => {
  it("defaults to disabled, masks both credentials on endpoint changes and requires both", async () => {
    for (const id of ["re0", "nullbr", "gying"] as const) expect(externalServiceDefault(id).enabled).toBe(false);
    const p = {...externalServiceDefault("re0"), enabled:true, secret:"app", secondarySecret:"token"};
    expect(editExternalService("re0", p, {...p, endpoint:"https://example.test", enabled:false, secret:"", secondarySecret:""})).toMatchObject({secret:"", secondarySecret:""});
    expect(parseExternalService("re0", JSON.stringify({...p, secondarySecret:""})).enabled).toBe(false);
    installExternalServiceReader(async id => externalServiceDefault(id));
    expect(await additionalResourceSources(["115", "quark"])).toEqual([]);
  });
  it("uses the actual TMDB ID, never attempts locked resources, and reuses run results across keywords", async () => {
    installExternalServiceReader(async id => ({...externalServiceDefault(id), enabled:id==="re0", secret:"app", secondarySecret:"token"}));
    const read = vi.fn(async (_id: string, url: string, init: RequestInit) => {
      if (url.endsWith("/api/open/resources/tv/123")) return {success:true,data:[
        {slug:"locked",title:"Locked",is_unlocked:false,unlock_points:50},
        {slug:"owned",title:"Owned",is_unlocked:true},
        {slug:"invalid",title:"Invalid",is_unlocked:true,validate_status:"invalid"},
      ]};
      expect(JSON.parse(String(init.body))).toEqual({slug:"owned"});
      expect(init.headers).toMatchObject({"X-API-Key":"app", Authorization:"Bearer token"});
      return {success:true,data:{url:"https://115.com/s/abc123",access_code:"abcd"}};
    });
    const provider = new MetadataResourceProvider("re0", ["115"], read);
    const input = { keyword:"title", workflowRunId:"run", media:{kind:"tv" as const,tmdbId:123,seasons:[1]} };
    const result = await provider.search(input);
    expect(result.candidates).toHaveLength(1);
    expect(result.candidates[0]?.providerPayload).toMatchObject({url:"https://115.com/s/abc123",password:"abcd"});
    expect(result.sourceHealth?.status).toBe("degraded");
    await provider.search({...input,keyword:"alias"});
    expect(read).toHaveBeenCalledTimes(2);
    await provider.search({keyword:"no id"});
    expect(read).toHaveBeenCalledTimes(2);
  });
  it("merges Nullbr responses for allowed drive types only and records partial failure", async () => {
    installExternalServiceReader(async id => ({...externalServiceDefault(id), enabled:id==="nullbr", secret:"key", secondarySecret:"app"}));
    const read = vi.fn(async (_id: string, url: string) => {
      if(url.includes("/115?"))return {"115":[{title:"Valid",share_link:"https://115.com/s/abcd"},{title:"Wrong host",share_link:"https://example.com/s/abcd"}],total_page:1};
      throw Error("network");
    });
    const result=await new MetadataResourceProvider("nullbr",["115","magnet"],read).search({keyword:"film",media:{kind:"movie",tmdbId:12}});
    expect(result.candidates).toHaveLength(1);
    expect(result.sourceHealth?.status).toBe("degraded");
    expect(read).toHaveBeenCalledTimes(2);
  });
});
