import {describe,expect,it,vi,afterEach} from "vitest";
import {generateText,tool} from "ai";
import {z} from "zod";
import {createAgentModel} from "../src/agent-model.js";
import {externalServiceDefault,parseExternalService,editExternalService,installExternalServiceReader,uninstallExternalServiceReaderForTests,installExternalProxyTransport,uninstallExternalProxyTransportForTests} from "../src/external-services.js";
afterEach(()=>{uninstallExternalProxyTransportForTests();uninstallExternalServiceReaderForTests();});
describe("OpenAI Responses protocol",()=>{
  it("preserves legacy chat defaults and persists explicit opt-in protocol",()=>{
    const prior=externalServiceDefault("llm");
    expect(prior).toMatchObject({protocol:"chat",reasoningEffort:"default",storeResponses:false,enabled:false});
    const cfg=editExternalService("llm",prior,{...prior,endpoint:"https://api.openai.com/v1",model:"gpt-6-luna",secret:"test-key",enabled:true,protocol:"responses",reasoningEffort:"low"});
    expect(parseExternalService("llm",JSON.stringify(cfg))).toEqual(cfg);
    expect(editExternalService("llm",cfg,{...cfg,reset:true})).toEqual(prior);
    expect(()=>editExternalService("llm",prior,{...prior,enabled:true,protocol:"responses",secret:""})).toThrow();
  });
  it("uses the native Responses endpoint, function tools and explicit reasoning without storage",async()=>{
    const endpoint="https://api.openai.com/v1";
    installExternalServiceReader(async id=>({...externalServiceDefault(id),enabled:id==="llm",endpoint:id==="llm"?endpoint:externalServiceDefault(id).endpoint,useProxy:id==="llm"}));
    const dispatch=vi.fn(async(_proxy:unknown,input:Parameters<typeof fetch>[0],init:RequestInit)=>{
      expect(String(input)).toBe(endpoint+"/responses");
      expect(init.redirect).toBe("error");
      expect(new Headers(init.headers).get("authorization")).toBe("Bearer test-key");
      const body=JSON.parse(String(init.body));
      expect(body).toMatchObject({model:"gpt-6-luna",store:false,reasoning:{effort:"low"},tools:[{type:"function",name:"lookup"}]});
      expect(body.include).toContain("reasoning.encrypted_content");
      return new Response(JSON.stringify({error:{message:"mock stop"}}),{status:400,headers:{"content-type":"application/json"}});
    });
    installExternalProxyTransport(async()=>({endpoint:"http://proxy.test:7890",username:"",password:""}),dispatch);
    const model=createAgentModel({baseURL:endpoint,modelId:"gpt-6-luna",apiKey:"test-key",protocol:"responses",reasoningEffort:"low"});
    await expect(generateText({model,prompt:"find a film",tools:{lookup:tool({inputSchema:z.object({title:z.string()}),execute:async()=>({ok:true})})},maxRetries:0})).rejects.toThrow();
    expect(dispatch).toHaveBeenCalledTimes(1);
    const [proxy,url,init]=dispatch.mock.calls[0]!;
    expect(proxy).toMatchObject({endpoint:"http://proxy.test:7890"});
    expect(String(url)).toBe(endpoint+"/responses");
    expect(JSON.parse(String(init.body))).toMatchObject({model:"gpt-6-luna",store:false,reasoning:{effort:"low"},tools:[{type:"function",name:"lookup"}]});
    expect(JSON.parse(String(init.body)).include).toContain("reasoning.encrypted_content");
    expect(dispatch.mock.calls[0]?.[0]).toMatchObject({endpoint:"http://proxy.test:7890"});
    uninstallExternalServiceReaderForTests();
    installExternalServiceReader(async id=>externalServiceDefault(id));
    await expect(generateText({model,prompt:"disabled",maxRetries:0})).rejects.toThrow();
    expect(dispatch).toHaveBeenCalledTimes(1);
  });
  it("leaves existing chat providers on chat/completions",async()=>{
    const fetchImpl=vi.fn(async(input:Parameters<typeof fetch>[0],init?:RequestInit)=>{
      expect(String(input)).toBe("https://example.test/v1/chat/completions");
      expect(JSON.parse(String(init?.body)).model).toBe("custom-model");
      return new Response(JSON.stringify({error:{message:"mock stop"}}),{status:400,headers:{"content-type":"application/json"}});
    });
    await expect(generateText({model:createAgentModel({baseURL:"https://example.test/v1",modelId:"custom-model",fetch:fetchImpl}),prompt:"hello",maxRetries:0})).rejects.toThrow();
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });
});
