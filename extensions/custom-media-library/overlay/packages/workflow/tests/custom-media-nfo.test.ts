import {describe,expect,it} from "vitest";
import {parseLocalNfo,applyLocalNfo} from "../src/custom-media-library/nfo.js";
describe("read-only standard NFO",()=>{
  it("reads explicit identity and never resolves external entities",()=>{
    expect(parseLocalNfo('<?xml version="1.0"?><movie><title>A &amp; B</title><year>2024</year><uniqueid type="tmdb" default="true">123</uniqueid><uniqueid type="imdb">tt1234567</uniqueid></movie>')).toMatchObject({kind:"movie",title:"A & B",year:2024,tmdbId:123,imdbId:"tt1234567"});
    expect(parseLocalNfo('<!DOCTYPE movie [<!ENTITY x SYSTEM "file:///etc/passwd">]><movie><title>&x;</title></movie>')).toBeNull();
    expect(parseLocalNfo('<movie><title>X</title><uniqueid type="tmdb">123</uniqueid><tmdbid>456</tmdbid></movie>')).toBeNull();
  });
  it("refuses conflicting IDs and episode numbering",()=>{
    const base={titleHint:"Old",yearHint:null,tmdbIdHint:123,seasonNumber:1,episodeNumber:2};
    expect(applyLocalNfo(base,{kind:"movie",title:"Other",tmdbId:456})).toMatchObject({ambiguousId:true,tmdbIdHint:null});
    expect(applyLocalNfo(base,{kind:"episodedetails",title:"Ep",season:1,episode:3})).toMatchObject({seasonNumber:null,episodeNumber:null});
  });
});
