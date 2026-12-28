import { splitLines } from "../markdown/parse.js";
import { singleLine } from "../markdown/tasks.js";

/**
 * Work project info: Work type + Quote No.
 * Canonical storage is project-note frontmatter (`work_type:` / `quote_no:`)
 * so vault sync carries it. Legacy tracker sections `## Systems` and
 * `## References` are read as Work type / Quote No until the first save,
 * which writes frontmatter and removes those legacy sections (values are
 * preserved in frontmatter, never dropped). Clearing removes both forms so
 * a cleared value cannot resurrect from a legacy section.
 */
export interface ProjectWorkInfo { workType: string | null; quoteNo: string | null }
export const cleanWorkInfoField=(v:string|null|undefined,max:number):string|null=>{
 if(!v)return null; const t=singleLine(v).replace(/\s+/g," ").trim();
 if(t.length>max) throw new Error(`That value is too long — shorten it to ${max} characters or less.`);
 return t||null;
};
const fmValue=(raw:string,key:string):string|null|undefined=>{
 const lines=splitLines(raw); if(lines[0]?.trim()!=="---")return undefined;
 const end=lines.findIndex((l,i)=>i>0&&l.trim()==="---"); if(end<0)return undefined;
 for(let i=1;i<end;i++){const m=lines[i]!.match(new RegExp(`^${key}\\s*:\\s*(.*)$`,"i")); if(!m)continue;
  let v=m[1]!.trim(); if(v.startsWith('"')){try{v=JSON.parse(v);}catch{v=v.replace(/^"|"$/g,"");}}
  else v=v.replace(/^'|'$/g,"");
  const c=cleanWorkInfoField(v,Number.MAX_SAFE_INTEGER); if(c)return c;}
 return undefined;
};
const sectionValue=(raw:string,heading:string):string|null=>{
 let inside=false; const parts:string[]=[];
 for(const line of splitLines(raw)){
  if(new RegExp(`^##\\s+${heading}\\s*:?\\s*$`,"i").test(line)){inside=true;continue;}
  if(/^#{1,2}\s/.test(line)){inside=false;continue;}
  if(!inside||!line.trim())continue;
  const body=(line.match(/^\s*[-*+]\s+(.*\S)\s*$/)?.[1]??line).trim();
  if(body&&!parts.includes(body))parts.push(body);
 }
 return parts.length?cleanWorkInfoField(parts.join(" · "),Number.MAX_SAFE_INTEGER):null;
};
export function parseProjectWorkInfo(raw:string):ProjectWorkInfo{
 const wt=fmValue(raw,"work_type"), qn=fmValue(raw,"quote_no");
 return {workType:wt!==undefined?wt:sectionValue(raw,"Systems"),
         quoteNo:qn!==undefined?qn:sectionValue(raw,"References")};
}
export function setNoteWorkInfo(raw:string,info:ProjectWorkInfo,title:string):string{
 const eol=raw.includes("\r\n")?"\r\n":"\n";
 let lines=raw.split(/\r?\n/);
 // Remove legacy sections (heading through before next #/##).
 const out:string[]=[]; let skip=false;
 for(const line of lines){
  if(/^##\s+(Systems|References)\s*:?\s*$/i.test(line)){skip=true;continue;}
  if(skip&&/^#{1,2}\s/.test(line))skip=false;
  if(!skip)out.push(line);
 }
 lines=out;
 const entries:[string,string|null][]=[["work_type",info.workType],["quote_no",info.quoteNo]];
 if(lines[0]?.trim()==="---"){
  const end=lines.findIndex((l,i)=>i>0&&l.trim()==="---");
  if(end>0){
   for(const [key,value] of entries){
    // Drop every existing key line (duplicates included), then insert once.
    for(let i=end-1;i>0;i--) if(new RegExp(`^${key}\\s*:`,"i").test(lines[i]!)) lines.splice(i,1);
    const close=lines.findIndex((l,i)=>i>0&&l.trim()==="---");
    if(value)lines.splice(close,0,`${key}: ${JSON.stringify(value)}`);
   }
   return lines.join(eol);
  }
 }
 const fm=[`project: ${JSON.stringify(title)}`,`title: ${JSON.stringify(title)}`,
  ...entries.filter(([,v])=>v).map(([k,v])=>`${k}: ${JSON.stringify(v)}`),"tags: [project]"];
 return `---${eol}${fm.join(eol)}${eol}---${eol}${eol}${lines.join(eol)}`;
}
