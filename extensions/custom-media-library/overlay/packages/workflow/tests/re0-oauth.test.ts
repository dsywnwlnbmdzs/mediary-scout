import { afterEach, describe, expect, it, vi } from "vitest";
import { editExternalService, externalServiceDefault, installExternalServiceReader, installExternalProxyTransport, parseExternalService, uninstallExternalProxyTransportForTests, uninstallExternalServiceReaderForTests } from "../src/external-services.js";
import { createRe0Authorization, parseRe0Tokens, re0NeedsRefresh, re0WithTokens, re0WithoutTokens, requestRe0Tokens, validRe0State } from "../src/re0-oauth.js";
const now=1700000000000;
const app={...externalServiceDefault("re0"),enabled:true,secret:"app-secret",re0ClientId:"client",re0RedirectUri:"https://scout.example/api/re0/oauth/callback"};
afterEach(()=>{uninstallExternalServiceReaderForTests();uninstallExternalProxyTransportForTests();});
describe("RE0 OAuth",()=>{
  it("allows explicit app setup before user authorization; rejects invalid callback and disabled service",()=>{
    const saved=editExternalService("re0",externalServiceDefault("re0"),app);
    expect(parseExternalService("re0",JSON.stringify(saved)).enabled).toBe(true);
    expect(()=>editExternalService("re0",saved,{...app,re0RedirectUri:"https://scout.example/other"})).toThrow();
    expect(()=>createRe0Authorization({...app,enabled:false},"owner",now)).toThrow();
  });
  it("binds state to browser, instance settings, owner and expiry, never places secret in URL",()=>{
    const {state,pending,url}=createRe0Authorization(app,"owner",now);
    const parsed=new URL(url);
    expect(parsed.origin).toBe("https://hdhive.com");
    expect(parsed.searchParams.get("client_id")).toBe("client");
    expect(parsed.searchParams.get("redirect_uri")).toBe(app.re0RedirectUri);
    expect(url).not.toContain("app-secret");
    expect(validRe0State(pending,state,state,"owner",app,now)).toBe(true);
    expect(validRe0State(pending,state,"bad","owner",app,now)).toBe(false);
    expect(validRe0State(pending,state,state,"other",app,now)).toBe(false);
    expect(validRe0State(pending,state,state,"owner",{...app,secret:"changed"},now)).toBe(false);
    expect(validRe0State(pending,state,state,"owner",app,now+600001)).toBe(false);
  });
  it("rotates refresh token, retains it only on renewal, and clears on app change or unlink",()=>{
    const tokens=parseRe0Tokens({success:true,data:{access_token:"access",refresh_token:"refresh",expires_in:3600,token_type:"Bearer"}},now);
    const linked=re0WithTokens(app,tokens);
    expect(re0NeedsRefresh(linked,now)).toBe(false);
    expect(re0NeedsRefresh(linked,now+3550000)).toBe(true);
    expect(re0WithTokens(linked,{access:"new",expiresAt:now+3600000},true).re0RefreshToken).toBe("refresh");
    const retained=editExternalService("re0",linked,{...app,secret:"",secondarySecret:""});
    expect(retained.re0RefreshToken).toBe("refresh");
    const changed=editExternalService("re0",linked,{...app,re0ClientId:"other",secondarySecret:""});
    expect(changed.secondarySecret).toBe("");
    expect(changed.re0RefreshToken).toBeUndefined();
    expect(re0WithoutTokens(linked).re0RefreshToken).toBeUndefined();
    expect(()=>parseRe0Tokens({success:true,data:{access_token:"bad",expires_in:0}},now)).toThrow();
  });
  it("routes exchange and refresh through the existing opt-in proxy transport",async()=>{
    installExternalServiceReader(async id=>id==="re0"?app:externalServiceDefault(id));
    const transport=vi.fn(async (_proxy:unknown,input:Parameters<typeof fetch>[0],init:RequestInit)=>{
      const url=String(input);
      expect(init.headers).toMatchObject({"X-API-Key":"app-secret"});
      expect(init.redirect).toBe("error");
      if(url.endsWith("/oauth/token"))expect(JSON.parse(String(init.body))).toEqual({grant_type:"authorization_code",code:"abc",redirect_uri:app.re0RedirectUri});
      else {expect(url.endsWith("/oauth/refresh")).toBe(true);expect(JSON.parse(String(init.body))).toEqual({refresh_token:"r"});}
      return new Response(JSON.stringify({success:true,data:{access_token:"token",expires_in:3600}}));
    });
    installExternalProxyTransport(async()=>({endpoint:"",username:"",password:""}),transport);
    await expect(requestRe0Tokens(app,{code:"abc"})).resolves.toMatchObject({access:"token"});
    await expect(requestRe0Tokens(app,{refreshToken:"r"})).resolves.toMatchObject({access:"token"});
    expect(transport).toHaveBeenCalledTimes(2);
    installExternalServiceReader(async id=>externalServiceDefault(id));
    await expect(requestRe0Tokens(app,{code:"abc"})).rejects.toThrow("EXTERNAL_SERVICE_DISABLED");
    expect(transport).toHaveBeenCalledTimes(2);
  });
});
