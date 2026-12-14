export const identityLabels = ["品牌 / 合同线索名称","控股集团 / 关系","登记主体 / 签约注意"];
export type Identity = {signingNotes?:string[];registrationId?:string;sharedNames?:string[];brandNames?:string[];groupRelations?:string[];registeredName?:string;alternateNames?:string[]};
export function identityCells(c:Identity & {name:string}){
  const brands=[...new Set((c.brandNames||[]).filter(Boolean))];
  const lead=brands.join(" / ")||c.registeredName||c.name;
  const registration=[c.registeredName,c.registrationId,...(c.signingNotes||[])].filter(Boolean);
  return [lead,(c.groupRelations||[]).join(" / "),registration.join(" · ")];
}
export const identityKey=(text:string)=>text.normalize("NFKD").replace(/\p{M}/gu,"").toLowerCase().replace(/[^\p{L}\p{N}]/gu,"");
export function identityTerms(c:Identity & {name:string}){
  return [...new Set([c.registeredName,c.name,...(c.brandNames||[]),c.registrationId,...(c.signingNotes||[]),...(c.alternateNames||[]),...(c.groupRelations||[])].filter((s):s is string=>!!s?.trim()))];
}
// Group, site and former names are useful search terms but cannot establish the employer.
export function ownershipNames(c:Identity & {name:string}){
  const shared=new Set((c.sharedNames||[]).map(identityKey));
  const candidates=[c.registeredName,...(c.brandNames||[]),...(!c.registeredName?[c.name]:[])];
  return [...new Set(candidates.filter((v):v is string=>!!v&&identityKey(v).length>=2&&!shared.has(identityKey(v))))];
}
export function mentionsOperator(c:Identity & {name:string},text:string){
  const words=(s:string)=>s.normalize("NFKD").replace(/\p{M}/gu,"").toLowerCase().replace(/[^\p{L}\p{N}]+/gu," ").trim();
  const hay=" "+words(text)+" ";
  const names=ownershipNames(c);
  if(c.registrationId&&identityKey(c.registrationId).length>=6&&identityKey(text).includes(identityKey(c.registrationId)))return true;
  return names.some(name=>{
    const k=words(name);
    if(hay.includes(" "+k+" "))return true;
    if((c.sharedNames||[]).length)return false;
    const base=k.replace(/ (s a|sa|ltda|ltd|inc|gmbh|llc|sarl|plc)$/u,"");
    return base.length>=4&&hay.includes(" "+base+" ");
  });
}
