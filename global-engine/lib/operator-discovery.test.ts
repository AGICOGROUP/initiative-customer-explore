import test from "node:test";
import assert from "node:assert/strict";
import { collectOperators } from "../operator-discovery";

test("按经营主体归并跨来源厂址，保留同市另外一家运营商与小厂名称", () => {
  const url = "https://example.org/roster";
  const row = (name: string, place: string, plant: string) => ({
    name,
    place,
    plant,
    url,
    quote: [name, plant, place].join(" · "),
  });
  const batch = {
    label: "公开名录",
    report: { source: "名录", ok: true, detail: "", count: 5 },
    rows: [
      row("Operadora Aurora", "Local/São Paulo", "Moagem Azul"),
      row("Operadora Aurora S.A.", "Local/SP", ""),
      row("Operadora Aurora S/A", "Local/SP", ""),
      row("Operadora Aurora", "Outro/SP", ""),
      row("Outro Operador", "Local/SP", ""),
      row("45,2%", "Local/SP", ""),
    ],
  };
  const result = collectOperators([batch], "巴西", "BR", "水泥厂");
  assert.equal(result.length, 2);
  assert.equal(result[0].sites.length, 1);
  assert.deepEqual(result[0].alternateNames, ["Moagem Azul"]);
  assert.equal(result[1].address, "Local/SP");
});

test("共享品牌不合并不同法人，同一法人跨品牌归并并保留不同厂址",()=>{
  const make=(registeredName:string,alias:string,place:string)=>({
    name:alias, alias,registeredName,groupRelation:"controlled by Delta Group",
    plant:"",place,url:"https://example.org/company",quote:registeredName+" trading as "+alias+" controlled by Delta Group",
  });
  const rows=[make("Alpha Ltd","Red Star","East"),make("Beta Ltd","Red Star","West"),make("Alpha Ltd","Blue Star","North")];
  const list=collectOperators([{label:"公报",rows,report:{source:"公报",ok:true,detail:"",count:3}}],"测试国","XX","制造");
  assert.equal(list.length,2);
  assert.deepEqual(list[0].brandNames,["Red Star","Blue Star"]);
  assert.equal(list[0].registeredName,"Alpha Ltd");
  assert.equal(list[1].registeredName,"Beta Ltd");
  assert.deepEqual(list[0].groupRelations,["controlled by Delta Group"]);
  assert.deepEqual(list[0].sites,["North"]);
});
test("同名不同登记号不误并，无归属厂址转入补查，登记号相同保留旧名",()=>{
  const row=(name:string,registrationId:string,place:string)=>({
    name,registeredName:registrationId?name:"",alias:"Orchid",registrationId,place,plant:"",
    url:"https://example.org/record",quote:[name,registrationId,"Orchid",place].join(" "),
  });
  const rows=[row("Orchid","","Unknown"),row("Orchid Ltd","AB123456","North"),row("Orchid Ltd","CD123456","South"),row("New Orchid Ltd","AB123456","West")];
  for(const items of [rows,[...rows].reverse()]){
    const pending:{name:string;place:string;url:string}[]=[];
    const result=collectOperators([{label:"来源",rows:items,report:{source:"登记",ok:true,count:4,detail:""}}],"测试国","XX","制造",pending);
    assert.equal(result.length,2);
    assert.equal(pending[0].place,"Unknown");
    assert.equal(result.find(c=>c.registrationId==="AB123456")?.sites.length,1);
  }
});
test("三字段判定不依赖旧名称，品牌相同但集团不同的待核主体分开",()=>{
 const rows=["West Group","East Group"].map((groupRelation,i)=>({
   name:"无效旧名称",brandName:"Iris",groupRelation,signingNote:"former contract",place:"Site "+i,plant:"",url:"https://example.org/record",quote:"Iris "+groupRelation+" former contract",
 }));
 const entries=collectOperators([{label:"协会",rows,report:{source:"协会",ok:true,count:2,detail:""}}],"测试国","XX","制造");
 assert.equal(entries.length,2);
 assert.deepEqual(entries.map(e=>e.name),["Iris","Iris"]);
 assert.deepEqual(entries[0].signingNotes,["former contract"]);
 assert.deepEqual(entries[1].groupRelations,["East Group"]);
 assert.ok(entries[0].sharedNames?.includes("Iris"));
});
test("同一运营方在同一市的两处独立编号厂址均保留", () => {
  const rows = ["North", "South"].map((plant, i) => ({
    name: "Amber Mills",
    place: "Metro",
    plant,
    locationId: String(i + 1),
    url: "https://example.org/map",
    quote: plant,
  }));
  const batch = {
    label: "年报",
    rows,
    report: { source: "年报", ok: true, detail: "", count: 2 },
  };
  const [company] = collectOperators([batch], "测试国", "XX", "纺织");
  assert.equal(company.sites.length, 1);
  assert.equal(company.sources.length, 1);
  assert.match(company.address, /North/);
  assert.match(company.sites[0], /South/);
});
