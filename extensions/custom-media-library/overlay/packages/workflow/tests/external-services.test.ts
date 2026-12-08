import {afterEach,describe,expect,it} from "vitest";
import {EXTERNAL_SERVICE_IDS,externalServiceDefault,parseExternalService,editExternalService,installExternalServiceReader,uninstallExternalServiceReaderForTests,externalService,serviceAllowed,requireServiceEndpoint} from "../src/external-services.js";
afterEach(uninstallExternalServiceReaderForTests);
describe("instance external service policy",()=>{
  it("defaults every optional external service to disabled, including invalid persisted records",()=>{
    for(const id of EXTERNAL_SERVICE_IDS){
      expect(parseExternalService(id,null).enabled).toBe(false);
      expect(parseExternalService(id,"{").enabled).toBe(false);
      expect(parseExternalService(id,'{"enabled":true}').enabled).toBe(false);
    }
  });
  it("does not forward a previously stored secret to a changed endpoint",()=>{
    const p={...externalServiceDefault("tmdb"),secret:"secret",enabled:true};
    expect(editExternalService("tmdb",p,{...p,endpoint:"https://example.test",secret:"",enabled:false}).secret).toBe("");
    expect(()=>editExternalService("tmdb",p,{...p,endpoint:"https://example.test",secret:"",enabled:true})).toThrow();
    expect(editExternalService("tmdb",p,{...p,reset:true})).toEqual(externalServiceDefault("tmdb"));
    expect(()=>editExternalService("tmdb",p,{...p,endpoint:"https://user:pass@example.test"})).toThrow();
  });
  it("fails closed if the instance reader fails, and observes changes without restart",async()=>{
    installExternalServiceReader(async()=>{throw Error("database");});
    expect(await serviceAllowed("tmdbProxy")).toBe(false);
    let cfg=externalServiceDefault("tmdbProxy");
    installExternalServiceReader(async()=>cfg);
    expect(await serviceAllowed("tmdbProxy")).toBe(false);
    cfg={...cfg,enabled:true};
    expect((await externalService("tmdbProxy"))?.enabled).toBe(true);
  });
});

import {vi} from "vitest";
import {webSearch,webFetchPages} from "../src/web-search.js";
describe("actual request boundary",()=>{
  it("rejects disabled, unexpected and prefix-lookalike URLs",async()=>{
    let enabled=false;
    installExternalServiceReader(async id=>({...externalServiceDefault(id),enabled:id==="tmdb"&&enabled}));
    await expect(requireServiceEndpoint("tmdb","https://api.themoviedb.org/3/movie/1")).rejects.toThrow();
    enabled=true;
    await expect(requireServiceEndpoint("tmdb","https://api.themoviedb.org/3/movie/1")).resolves.toBeUndefined();
    await expect(requireServiceEndpoint("tmdb","https://api.themoviedb.org/30/movie/1")).rejects.toThrow();
    await expect(requireServiceEndpoint("tmdb","https://api.themoviedb.org.example.test/3/movie/1")).rejects.toThrow();
    await expect(requireServiceEndpoint(["tmdb","tmdbProxy"],"https://tmdb-proxy.mediaryscout.app/movie/1")).rejects.toThrow();
  });
  it("never calls web research providers while disabled even with explicit legacy settings",async()=>{
    installExternalServiceReader(async id=>externalServiceDefault(id));
    const fetchImpl=vi.fn(async()=>new Response("no"));
    const options={llmBaseURL:"https://api.deepseek.com",llmApiKey:"legacy",fetch:fetchImpl};
    expect(await webSearch("private query",options)).toEqual([]);
    expect(await webFetchPages(["https://example.test"],options)).toEqual([]);
    expect(fetchImpl).not.toHaveBeenCalled();
  });
});
