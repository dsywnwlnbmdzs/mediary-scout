import {afterEach,describe,expect,it} from "vitest";
import {EXTERNAL_SERVICE_IDS,externalServiceDefault,parseExternalService,editExternalService,installExternalServiceReader,uninstallExternalServiceReaderForTests,externalService,serviceAllowed} from "../src/external-services.js";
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
