import {describe,it,expect,vi} from "vitest";
import {Pan115CookieClient} from "../src/pan115-cookie-client.js";
import {QuarkCookieClient} from "../src/quark-cookie-client.js";
describe("Custom library full pagination",()=>{
  it("Quark scans beyond 50 entries and rejects a truncated page",async()=>{
    const rows=Array.from({length:121},(_,i)=>({fid:String(i+1),file_name:"Movie "+i+".mkv",dir:false,size:1000,pdir_fid:"0"}));
    const fetchJson=vi.fn(async(url:string)=>{
      const n=Number(new URL(url).searchParams.get("_page"));
      return {code:0,metadata:{_total:rows.length},data:{list:rows.slice((n-1)*50,n*50)}};
    });
    const client=new QuarkCookieClient({cookie:"test",fetchJson,sleep:async()=>{}});
    expect(await client.listItemsComplete({directoryId:"0"})).toHaveLength(121);
    expect(fetchJson).toHaveBeenCalledTimes(3);
    const bad=new QuarkCookieClient({cookie:"test",sleep:async()=>{},fetchJson:async()=>({code:0,metadata:{_total:121},data:{list:rows.slice(0,2)}})});
    await expect(bad.listItemsComplete({directoryId:"0"})).rejects.toThrow("INCOMPLETE_LIST");
  });
  it("Quark rejects repeated pages and a changing total",async()=>{
    const rows=Array.from({length:50},(_,i)=>({fid:String(i+1),file_name:"Movie "+i,dir:false}));
    const repeated=new QuarkCookieClient({cookie:"test",sleep:async()=>{},fetchJson:async()=>({code:0,metadata:{_total:100},data:{list:rows}})});
    await expect(repeated.listItemsComplete({directoryId:"0"})).rejects.toThrow("DUPLICATE_ENTRY");
    const changing=new QuarkCookieClient({cookie:"test",sleep:async()=>{},fetchJson:async url=>({
      code:0,metadata:{_total:new URL(url).searchParams.get("_page")==="1"?100:99},data:{list:rows},
    })});
    await expect(changing.listItemsComplete({directoryId:"0"})).rejects.toThrow("INCOMPLETE_LIST");
  });
  it("115 stitches pages and rejects a missing page or fallback directory",async()=>{
    const rows=Array.from({length:203},(_,i)=>({fid:String(i+1),n:"Movie "+i+".mkv",s:1000}));
    const client=new Pan115CookieClient({cookie:"test",listPageDelayMs:0,fetchJson:async url=>{
      const offset=Number(new URL(url).searchParams.get("offset"));
      return {state:true,cid:"folder",count:rows.length,data:rows.slice(offset,offset+200)};
    }});
    expect(await client.listItemsComplete({directoryId:"folder"})).toHaveLength(203);
    const bad=new Pan115CookieClient({cookie:"test",listPageDelayMs:0,fetchJson:async url=>{
      const offset=Number(new URL(url).searchParams.get("offset"));
      return {state:true,cid:offset===0?"folder":"0",count:rows.length,data:rows.slice(offset,offset+200)};
    }});
    await expect(bad.listItemsComplete({directoryId:"folder"})).rejects.toThrow("DIRECTORY_CHANGED");
  });
});
