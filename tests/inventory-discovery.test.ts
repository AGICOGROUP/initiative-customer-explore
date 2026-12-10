import assert from "node:assert/strict";
import { test } from "node:test";
import { inventoryDiscoveryPrompt, inventoryHandoff, inventoryPlan, isInventoryDiscovery } from "../src/inventory-discovery";
import { catalogLeads, isBrazilCementCatalog } from "../src/snic-directory";
import { discoverInBatches } from "../src/discovery";
import { companyDiscoveryAgentSchema, inputSchema, inventoryDiscoveryAgentSchema } from "../src/domain";
import { openDB, migrate } from "../src/db";
import { Store } from "../src/store";
import { Worker } from "../src/worker";
import type { agent } from "../src/agent";

const inventoryInput = inputSchema.parse({
  country: "巴西", type: "中小型水泥厂", product: "水泥生产线", target: 200, minutes: 120,
  notes: "本次任务的主要目标是找到巴西中小型水泥厂,越多越好,找到的公司要挖掘的深入,吧能挖的资料信息都挖出来,我方产品本次可以不考虑,是否水泥生产线的需求也不考虑,找到尽可能多的巴西中小型水泥厂,挖掘出尽可能详细的企业公司背景信息,近几年动态,公司的官网,地址,联系有限,公司的联系人,联系人联系方式等,这些应有尽有.",
});
const purchaseInput = { ...inventoryInput, notes: "查中小水泥厂的设备采购和产线扩建，核实预算和选型进展。" };
const completenessInput = inputSchema.parse({
  mode: "discover", type: "中小型水泥厂", country: "巴西", product: "水泥生产线", target: 100, minutes: 120,
  notes: "本轮主要测试企业背调资料的完整度。寻找巴西中小型水泥生产企业，包括有实际生产业务的粉磨厂，不要求有设备采购需求。发现阶段，有公开来源能识别运营企业并证明其从事水泥生产，即可先收为候选；规模暂不清楚的标记待核。逐家背调时，重点查官网、企业邮箱、电话、厂址、规模、近两年经营动态，以及关键联系人的姓名、职位和公开工作邮箱或直线电话。查到的信息填写到档案和 Excel 对应字段。只查到总机或通用邮箱时，填入企业联系方式栏。",
});

test("SNIC directory leads keep distinct labels at one city and reach inventory discovery only", () => {
  const rows = [
    {label:"MIZU",anchor:"#mizu",quote:"Mogi das Cruzes – SP – MOAGEM"},
    {label:"TUPI",anchor:"#tupi",quote:"Mogi das Cruzes – SP – MOAGEM"},
  ];
  assert.equal(isBrazilCementCatalog(inventoryInput), true);
  assert.equal(isBrazilCementCatalog({...inventoryInput,type:"",notes:"找巴西中小型水泥厂，暂不考虑采购需求"}), true);
  assert.equal(isBrazilCementCatalog({...inventoryInput,type:"",notes:"只查当地生产企业"}), false);
  assert.equal(isBrazilCementCatalog({...inventoryInput,type:"",notes:"只查预制厂，排除巴西水泥厂。不考虑采购"}), false);
  assert.equal(isBrazilCementCatalog({...inventoryInput,type:"混凝土搅拌站",notes:"水泥生产线"}), false);
  assert.equal(isBrazilCementCatalog({...inventoryInput, mode:"refresh"}), false);
  assert.equal(isBrazilCementCatalog({...inventoryInput, country:"墨西哥"}), false);
  const leads = catalogLeads([...rows, rows[0]], []);
  assert.equal(leads.length, 2);
  assert.equal(leads[0].sites.length, 1);
  assert.deepEqual(catalogLeads(rows, ["Mizu"]), [leads[1]]);
  const make = (independent: boolean) => inventoryDiscoveryPrompt(inventoryInput,
    {directoryLeads: leads, independent, limit: 2, budget: 2, names: [], attempted: [], queries: []});
  assert.match(make(false), /标签可能是品牌或集团/);
  assert.ok(make(false).includes("https://snic.org.br/fabricas-localizacoes.php#tupi"));
  assert.ok(!make(true).includes("#tupi"));
});

test("Chinese inventory notes carry their scope through the same historical discovery path as procurement", async () => {
  assert.equal(isInventoryDiscovery(inventoryInput), true);
  assert.equal(isInventoryDiscovery(purchaseInput), false);
  assert.equal(isInventoryDiscovery({ type: "工厂", notes: "不考虑采购周期，但仍需核实采购" }), false);
  assert.equal(isInventoryDiscovery({ type: "工厂", notes: "不要求企业具备现有设备采购意向" }), true);
  assert.equal(isInventoryDiscovery({ type: "工厂", notes: "设备采购需求不作为入围条件" }), true);
  assert.equal(isInventoryDiscovery({ type: "工厂", notes: "不要求企业必须有设备采购需求" }), true);
  const local = inventoryPlan({ country: "巴西", notes: "仅限圣保罗，采购不考虑" });
  assert.equal(local.planned.length, 4);
  assert.ok(local.planned.every(d => d.endsWith("用户指定市场")));
  const db = await openDB(":memory:");
  try {
    await migrate(db);
    const store = new Store(db);
    for (const [key, input, inventory] of [
      ["inventory-discovery", inventoryInput, true],
      ["completeness-discovery", completenessInput, true],
      ["purchase-discovery", purchaseInput, false],
      ["mixed-intent-discovery", { ...completenessInput, notes: completenessInput.notes + "同时也需要核实设备采购线索。" }, false],
    ] as const) {
      const run = await store.create(key, input);
      let called = 0;
      const capture: typeof agent = async (prompt, schema) => {
        called++;
        assert.equal(schema, companyDiscoveryAgentSchema);
        assert.equal(prompt.includes("优先核实公开采购线索"), !inventory);
        assert.match(prompt, /地区 × 细分活动 × 来源类型/u);
        assert.equal(prompt.includes("用户未要求采购研判"), inventory);
        assert.doesNotMatch(prompt, /本批唯一调查方向|规模未明填 unverified/u);
        throw Error("isolated capture after prompt");
      };
      await new Worker(store, null, undefined, undefined, 1, capture).tick(run.id);
      assert.equal(called, 1);
      assert.equal((await store.events(run.id)).some(e => e.kind === "research_version"), true);
    }
  } finally { await db.close(); }
});

test("registered manufacturing and listed plant operators reach the same queue with no website or size requirement", () => {
  const reg = "https://registry.example/industrial", roster = "https://association.example/edition-2026#page=12";
  const candidate = (name: string, producerSourceUrl: string, producerEvidence: string) => ({
    name, location: "", lead: null, website: "", reason: "", producerSourceUrl, producerEvidence, sizeStatus: "unverified",
  });
  const receipt = inventoryDiscoveryAgentSchema.parse({
    candidates: [
      candidate("Serra Cimentos Ltda", reg, "Registro industrial: fabricação de cimento"),
      candidate("Ponte Fabricação S.A.", roster, "Listado como operador da fábrica"),
      candidate("Grupo Atlântico S.A.", roster, "Listado como fabricante de cimento"),
      candidate("Ponto Comercial Ltda", "", "resultado sem fonte"),
    ],
    reviewedSubjects: [
      { name: "Grupo Atlântico S.A.", aliases: ["Marca Costa"], finding: "clearly_large", sourceUrl: roster,
        evidence: "Grupo Atlântico: doze fábricas e presença nacional" },
      { name: "Ponto Comercial Ltda", aliases: [], finding: "not_producer", sourceUrl: reg,
        evidence: "Atividade exclusiva de comércio atacadista" },
    ],
    openedSources: [reg, roster], coverage: "", queries: ["fabricantes"], nextSteps: [],
  });
  const handoff = inventoryHandoff(receipt);
  assert.deepEqual(handoff.candidates.map(x => [x.name, x.website]), [["Serra Cimentos Ltda",""], ["Ponte Fabricação S.A.",""]]);
  assert.ok(handoff.candidates.every(x => x.reason.includes("规模待核") && x.reason.includes("https://")));
  assert.equal(handoff.inventoryCoverage.subjects.length, 2);
});

test("zero-yield sources and reviewed aliases are handed off; an exact stale recheck is skipped but a new page is tried", async () => {
  const original = "https://register.example/permits#page=3";
  const nextPage = "https://register.example/permits#page=8";
  const called: string[] = [];
  const plan = inventoryPlan(inventoryInput);
  const result = await discoverInBatches({
    limit: 12, target: 1, signal: new AbortController().signal,
    inventory: { ...plan, planned: [plan.planned[0]] },
    search: async ({batch, direction, inventoryCoverage}) => {
      called.push(direction!);
      if (batch === 1) return { candidates: [], coverage: "原件已核", queries: ["lista"], nextSteps: ["重查｜"+original, "重查｜"+nextPage],
        inventoryCoverage: { sources: [original], subjects: [{ name: "Operadora Costa S.A.", aliases: ["Costa Matriz"],
          sourceUrl: original, finding: "clearly_large", evidence: "doze fábricas" }] } };
      assert.deepEqual(inventoryCoverage?.sources, [{url: original, noNew: true}]);
      const prompt = inventoryDiscoveryPrompt(inventoryInput, {
        direction, independent: false, limit: 1, budget: 5, names: [], attempted: [], queries: [], coverage: inventoryCoverage,
      });
      assert.match(prompt, /Operadora Costa.*Costa Matriz/u);
      assert.match(prompt, /register\.example\/permits#page=3/u);
      assert.match(prompt, /有明确的新文件、页码/u);
      return { candidates: [{ name: "Empresa Nova", reason: "fábrica", website: "" }],
        coverage: "novo", queries: ["segunda página"], nextSteps: [] };
    },
    save: async () => {},
  });
  assert.deepEqual(called, [plan.planned[0], "重查｜"+nextPage]);
  assert.equal(result.stopReason, "target");
});

test("after zero-yield inventory batches, aliases are skipped and a new regional source still reaches the target", async () => {
  const plan = inventoryPlan(inventoryInput);
  const south = "生产与运营许可证｜巴西南部";
  const duplicate = "Licenças de operação na região Sul do Brasil";
  assert.equal(plan.directionKey(south), plan.directionKey(duplicate));
  assert.notEqual(plan.directionKey("运营许可证｜São Paulo"), plan.directionKey("运营许可证｜Minas Gerais"));
  assert.notEqual(plan.directionKey("运营许可证｜Mato Grosso do Sul"), plan.directionKey("运营许可证｜Mato Grosso"));
  const scheduled: string[] = [];
  const result = await discoverInBatches({
    limit: 12, target: 2, signal: new AbortController().signal,
    inventory: { ...plan, planned: [plan.planned[0], south] },
    search: async ({ batch, direction }) => {
      assert.ok(direction);
      scheduled.push(direction);
      const candidate = (n: number) => ({ name: "Empresa " + n, reason: "produção", website: "" });
      return { candidates: batch <= 2 ? [candidate(1)] : [candidate(2)],
        coverage: "Isolado", queries: ["variação " + batch],
        nextSteps: [duplicate, "企业登记｜巴西东北"] };
    }, save: async () => {},
  });
  assert.deepEqual(scheduled, [plan.planned[0], south, "企业登记｜巴西东北"]);
  assert.equal(result.stopReason, "target");
  assert.equal(result.discovery.candidates.length, 2);
});
