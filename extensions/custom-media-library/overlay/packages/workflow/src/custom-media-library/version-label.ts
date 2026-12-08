/** Filename-declared labels only. They are not probed media properties and do
 * not claim that an ISO is supported by every player. Never use these labels
 * as the identity of a movie or merge different cloud file IDs. */
export function customMediaVersionTags(filename:string,quality?:string|null):string[]{
  const text=filename.normalize("NFKC");
  const tags:string[]=[];
  const has=(re:RegExp)=>re.test(text);
  if(has(/(?:^|[^a-z0-9])(?:8k|4320p)(?![a-z0-9])/i))tags.push("8K");
  else if(has(/(?:^|[^a-z0-9])(?:4k|2160p|uhd|ultrahd)(?![a-z0-9])/i))tags.push("4K");
  else if(has(/(?:^|[^a-z0-9])1080[pi](?![a-z0-9])/i))tags.push("1080P");
  else if(has(/(?:^|[^a-z0-9])720p(?![a-z0-9])/i))tags.push("720P");
  else if(quality&&/^(?:4K|8K|2160P|1080P|720P)$/i.test(quality))tags.push(quality.toUpperCase()==="2160P"?"4K":quality.toUpperCase());
  if(/\.iso$/i.test(text))tags.push("原盘 ISO");
  else if(has(/(?:^|[^a-z0-9])remux(?![a-z0-9])/i))tags.push("REMUX");
  else if(has(/(?:^|[^a-z0-9])(?:blu[ ._-]?ray|bdmv)(?![a-z0-9])/i))tags.push("Blu-ray");
  else if(has(/(?:^|[^a-z0-9])web[ ._-]?dl(?![a-z0-9])/i))tags.push("WEB-DL");
  else if(has(/(?:^|[^a-z0-9])web[ ._-]?rip(?![a-z0-9])/i))tags.push("WEBRip");
  if(has(/导演剪辑|director['’]?s?[ ._-]+cut/i))tags.push("导演剪辑版");
  if(has(/加长|extended(?:[ ._-]+(?:cut|edition))?/i))tags.push("加长版");
  if(has(/剧场版|theatrical(?:[ ._-]+(?:cut|edition))?/i))tags.push("剧场版");
  if(has(/未分级|unrated/i))tags.push("未分级版");
  if(has(/(?:^|[^a-z0-9])imax(?![a-z0-9])/i))tags.push("IMAX");
  if(has(/(?:^|[^a-z0-9])3d(?![a-z0-9])/i))tags.push("3D");
  if(has(/(?:^|[^a-z0-9])2in1(?![a-z0-9])/i))tags.push("双版本");
  if(has(/杜比视界|(?:^|[^a-z0-9])(?:dolby[ ._-]*vision|dovi|dv)(?![a-z0-9])/i))tags.push("Dolby Vision");
  if(has(/(?:^|[^a-z0-9])hdr10\+(?![a-z0-9])/i))tags.push("HDR10+");
  else if(has(/(?:^|[^a-z0-9])hdr10(?![a-z0-9])/i))tags.push("HDR10");
  else if(has(/(?:^|[^a-z0-9])hdr(?![a-z0-9])/i))tags.push("HDR");
  if(has(/(?:^|[^a-z0-9])(?:hevc|[xh][ ._-]?265)(?![a-z0-9])/i))tags.push("HEVC");
  else if(has(/(?:^|[^a-z0-9])(?:avc|[xh][ ._-]?264)(?![a-z0-9])/i))tags.push("AVC");
  else if(has(/(?:^|[^a-z0-9])av1(?![a-z0-9])/i))tags.push("AV1");
  if(has(/(?:^|[^a-z0-9])atmos(?![a-z0-9])/i))tags.push("Atmos");
  if(has(/(?:^|[^a-z0-9])true[ ._-]?hd(?![a-z0-9])/i))tags.push("TrueHD");
  if(has(/(?:^|[^a-z0-9])dts[ ._-]+x(?![a-z0-9])/i))tags.push("DTS:X");
  else if(has(/(?:^|[^a-z0-9])dts[ ._-]?hd[ ._-]?ma(?![a-z0-9])/i))tags.push("DTS-HD MA");
  return tags;
}
export function customMediaVersionLabel(filename:string,quality?:string|null):string {
  return customMediaVersionTags(filename,quality).join(" · ")||"原始版本";
}
