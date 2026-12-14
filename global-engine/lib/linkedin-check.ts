// Count separate searches, never a mention in a title, snippet or open-page action.
export function linkedinCheck(actions:string[], names:string[]){
  const queries=actions.flatMap(raw=>{
    const a=JSON.parse(raw);
    return a.type==="search" ? (Array.isArray(a.queries)?a.queries:[a.query]).filter((q:unknown):q is string=>typeof q==="string") as string[] : [];
  });
  const company=queries.some(q=>/site:(?:[\w-]+\.)*linkedin\.com\/company\b/i.test(q));
  const people=queries.some(q=>/site:(?:[\w-]+\.)*linkedin\.com\/in\b/i.test(q)&&!/linkedin\.com\/company\b/i.test(q));
  const normalize=(s:string)=>s.normalize("NFKD").replace(/\p{M}/gu,"").toLowerCase().replace(/[^\p{L}\p{N}]/gu,"");
  const targeted=queries.some(q=>/e-?mail|@|tel|phone|contact|contato|correo|contacto|邮箱|电话|联系|courriel|celular|mobile|whatsapp/i.test(q)&&
    names.some(name=>normalize(name)&&normalize(q).includes(normalize(name))));
  return {company,people,targeted,complete:company&&people};
}
