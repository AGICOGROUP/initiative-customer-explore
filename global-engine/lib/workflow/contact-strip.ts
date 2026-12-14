type Activity={time:number;kind:string;detail:string};
export function contactStrip(rows:Activity[]=[],since=0){
  const seen=new Set<string>();
  for(const row of rows){
    if(row.time<since)continue;
    if(row.kind==="逐企回收"){
      try{if(!JSON.parse(row.detail).issue)seen.add("save")}catch{}
    }
    if(row.kind!=="研究执行")continue;
    try{
      const event=JSON.parse(row.detail);
      if(event.kind==="职位与渠道核验"){
        seen.add("proof");
        if(event.linkedin?.company)seen.add("company");
        if(event.linkedin?.people)seen.add("profile");
        if(event.linkedin?.targeted)seen.add("reach");
      }
      if(!event.company||!event.action)continue;
      const action=JSON.parse(event.action);
      const queries=action.queries??[action.query||action.url||""];
      for(const q of queries){
        if(/linkedin\.com\/company\b/i.test(q))seen.add("company");
        if(/linkedin\.com\/in\b/i.test(q))seen.add("profile");
        if(!/linkedin/i.test(q)&&/site:|diretoria|management|leadership|equipe|governança|官网|管理层|fornecedores|official|team\b/i.test(q))seen.add("site");
        if(/associa|sindicato|congress|licita|confer|tender|招标|协会|行业|采购|certifica|seminar|procurement|evento/i.test(q))seen.add("industry");
        if(/telefone|phone|e-?mail|contato|contact|whatsapp|电话|邮箱|转接|@/i.test(q))seen.add("reach");
      }
    }catch{/* An incomplete log line is not proof of activity. */}
  }
  return [["site","官网与团队"],["industry","行业与采购"],["company","领英企业页"],["profile","领英个人页"],["reach","电话与邮箱追查"],["proof","任职与渠道核验"],["save","逐企入档"]].map(([id,title])=>({id,title,recent:seen.has(id),latest:seen.values().next().value===id}));
}
