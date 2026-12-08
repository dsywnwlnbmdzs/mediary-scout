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


import {externalProxyDefault,parseExternalProxy,editExternalProxy,externalServiceFetch,installExternalProxyTransport,uninstallExternalProxyTransportForTests} from "../src/external-services.js";
afterEach(uninstallExternalProxyTransportForTests);
describe("per-service proxy routing",()=>{
  it("defaults old records to direct and resets proxy selection independently",()=>{
    const old={enabled:true,endpoint:"https://example.test",secret:"",model:""};
    expect(parseExternalService("artwork",JSON.stringify(old)).useProxy).toBe(false);
    const cfg={...externalServiceDefault("artwork"),useProxy:true};
    expect(editExternalService("artwork",cfg,{...cfg,reset:true}).useProxy).toBe(false);
    expect(parseExternalProxy(null)).toEqual(externalProxyDefault());
    expect(editExternalProxy(externalProxyDefault(),{endpoint:"http://192.168.1.1:7890/",username:"",password:""}).endpoint).toBe("http://192.168.1.1:7890");
    expect(()=>editExternalProxy(externalProxyDefault(),{endpoint:"socks5://proxy.test:1080",username:"",password:""})).toThrow();
    const prior={endpoint:"http://proxy.test:7890",username:"me",password:"secret"};
    expect(editExternalProxy(prior,{endpoint:"http://other.test:7890",username:"me",password:""}).password).toBe("");
  });
  it("routes requests separately, never dispatches a disabled service or falls back after proxy error",async()=>{
    let enabled=true,useProxy=true,endpoint="http://proxy.test:7890";
    installExternalServiceReader(async id=>({...externalServiceDefault(id),enabled:id==="artwork"?enabled:id==="tmdbProxy",useProxy:id==="artwork"&&useProxy}));
    const calls:unknown[]=[];
    let fail=false;
    installExternalProxyTransport(async()=>({endpoint,username:"",password:""}),async(proxy,input,init)=>{
      calls.push({proxy,input,redirect:init.redirect,cache:init.cache});
      if(fail)throw Error("proxy offline");
      return new Response("ok");
    });
    const a="https://image.tmdb.org/t/p/w500/file.jpg",b="https://tmdb-proxy.mediaryscout.app/movie/1";
    await externalServiceFetch("artwork",a);
    await externalServiceFetch("tmdbProxy",b);
    expect(calls).toEqual([{proxy:{endpoint,username:"",password:""},input:a,redirect:"error",cache:"no-store"},{proxy:null,input:b,redirect:"error",cache:"no-store"}]);
    enabled=false;
    await expect(externalServiceFetch("artwork",a)).rejects.toThrow("EXTERNAL_SERVICE_DISABLED");
    enabled=true;endpoint="";
    await expect(externalServiceFetch("artwork",a)).rejects.toThrow("EXTERNAL_PROXY_NOT_CONFIGURED");
    expect(calls).toHaveLength(2);
    endpoint="http://proxy.test:7890";fail=true;
    await expect(externalServiceFetch("artwork",a)).rejects.toThrow("proxy offline");
    expect(calls).toHaveLength(3);
    fail=false;useProxy=false;
    await externalServiceFetch("artwork",a);
    expect(calls[3]).toMatchObject({proxy:null});
  });
});

it("reads incomplete credential records as disabled",()=>{
  for(const id of ["tmdb","jev","haisou","prowlarr","assrt","bark","serverchan","wecom"] as const){
    const cfg={...externalServiceDefault(id),endpoint:"https://example.test",enabled:true};
    expect(parseExternalService(id,JSON.stringify(cfg))).toEqual({...cfg,enabled:false});
  }
});
