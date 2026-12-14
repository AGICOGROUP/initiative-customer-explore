import {identityKey,identityTerms} from "./lib/company-identity";
import { readMarketTables } from "./market-tables";
import { createHash } from "node:crypto";
import { planSearch } from "./vendor/global-customer-explore/src/lib/gazetteer";
import { discoverDirectory } from "./vendor/global-customer-explore/src/lib/mining/directory";
import { discoverIndustryBase } from "./vendor/global-customer-explore/src/lib/mining/gem";
import { obviouslyNotCompany } from "./vendor/global-customer-explore/src/lib/mining/news";
import {
  loadRegions,
  searchOverpass,
} from "./vendor/global-customer-explore/src/lib/mining/deep";
import { idleWorkflow } from "./vendor/global-customer-explore/src/lib/workflow/graph";
import type { Company, DiscoverResponse, SourceReport } from "./lib/types";
import {
  locateMarketSources,
  discoveryTrace,
  researchOperators as searchVerifiedOperators,
  type MarketSources,
} from "./research-executor";

type Row = {
  name: string;
  place: string;
  plant: string;
  url: string;
  quote: string;
  alias?: string;
  brandName?:string;
  signingNote?:string;
  registeredName?:string;
  formerName?:string;
  groupRelation?:string;
  registrationId?:string;
  brands?: string[];
  locationId?: string;
};
type Batch = { label: string; rows: Row[]; report: SourceReport };
const key = (s: string) =>
  s
    .normalize("NFKD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
const legal = (s: string) =>
  key(s.replace(/\s+(?:S[./]?\s*A\.?|Ltda\.?|Sarl|Ltd\.?|LLC|Inc\.?)$/iu, ""));
const brStates = Object.fromEntries(
  "AC:Acre|AL:Alagoas|AP:Amapá|AM:Amazonas|BA:Bahia|CE:Ceará|DF:Distrito Federal|ES:Espírito Santo|GO:Goiás|MA:Maranhão|MT:Mato Grosso|MS:Mato Grosso do Sul|MG:Minas Gerais|PA:Pará|PB:Paraíba|PR:Paraná|PE:Pernambuco|PI:Piauí|RJ:Rio de Janeiro|RN:Rio Grande do Norte|RS:Rio Grande do Sul|RO:Rondônia|RR:Roraima|SC:Santa Catarina|SP:São Paulo|SE:Sergipe|TO:Tocantins"
    .split("|")
    .map((pair) => {
      const [uf, name] = pair.split(":");
      return [key(name), uf.toLowerCase()];
    }),
);
function placeKey(place: string, code: string) {
  if (code !== "BR") return key(place);
  const parts = place
    .split(/[,/·]|\s[-–—]\s/)
    .map(key)
    .filter((p) => p && !["brasil", "brazil"].includes(p));
  if (parts.length > 1)
    parts[parts.length - 1] = brStates[parts.at(-1)!] || parts.at(-1)!;
  return parts
    .join(" ")
    .replace(/\bsto\b/g, "santo")
    .replace(/\bsta\b/g, "santa");
}
export function collectOperators(
  batches: Batch[],
  country: string,
  code: string,
  industry: string,
  unresolved?: {name:string;place:string;url:string}[],
) {
  type Unit = {
    names: Set<string>;
    registeredName:string;
    registrationId:string;
    brands:Set<string>;
    groups:Set<string>;
    signing:Set<string>;
    aliases: Set<string>;
    sites: Map<string, string>;
    notes: Set<string>;
    refs: Map<string, string>;
  };
  const units = new Map<string, Unit>();
  const excluded: { name: string; url: string; reason: string }[] = [];
  const evidence = batches.flatMap(({rows,label})=>rows.flatMap(row=>{
    const literal=(v?:string)=>v?.trim() && key(v) && (" "+key(row.quote)+" ").includes(" "+key(v)+" ")?v.trim():"";
    const registered=literal(row.registeredName);
    const former=literal(row.formerName);
    const brand=literal(row.brandName)||literal(row.alias);
    const signing=literal(row.signingNote);
    const name=registered||brand||(row.brandName===undefined?row.name.trim():"");
    if(!registered&&((former&&key(name)===key(former))||key(name)===key(row.groupRelation||"")||key(name)===key(row.plant)&&!brand)){
      unresolved?.push({name,place:row.place,url:row.url});
      excluded.push({name,url:row.url,reason:"仅有旧称、集团关系或厂站名，需核实运营主体"});
      return [];
    }
    if(!legal(name)||obviouslyNotCompany(name)||!/^https?:\/\//i.test(row.url)){
      excluded.push({name,url:row.url,reason:"企业名称或公开来源格式未通过"});
      return [];
    }
    const number=registered?literal(row.registrationId):"";
    const registrationId=identityKey(number).length>=6?number:"";
    const group=literal(row.groupRelation);
    const brands=[...new Set([brand,...(row.brands||[]).map(literal)].filter(v=>v&&key(v)!==key(registered)&&key(v)!==key(row.plant)&&key(v)!==key(group)))];
    return [{row,label,name,registered,registrationId,group,brands,former,signing}];
  }));
  // Index evidence before merging so the first row for a shared brand cannot claim every site.
  const numbers=new Map<string,Set<string>>();
  const links=new Map<string,Set<string>>();
  const siteLinks=new Map<string,Set<string>>();
  const groupLinks=new Map<string,Set<string>>();
  const brandGroups=new Map<string,Set<string>>();
  function add(map:Map<string,Set<string>>,k:string,id:string){
    if(!k)return;
    const ids=map.get(k)||new Set<string>();
    ids.add(id);map.set(k,ids);
  }
  for(const e of evidence)if(e.registrationId)add(numbers,identityKey(e.registered),"reg:"+identityKey(e.registrationId));
  const records=evidence.map(e=>{
    const k=identityKey(e.registered);
    const known=numbers.get(k);
    const strong=e.registrationId?"reg:"+identityKey(e.registrationId):known?.size===1?[...known][0]:k&&!known?"legal:"+k:"";
    const names=[e.name,...e.brands].map(legal).filter(Boolean);
    const site=placeKey(e.row.place,code);
    if(e.group)for(const n of names){
      add(brandGroups,n,identityKey(e.group));
      if(strong)add(groupLinks,identityKey(e.group)+"|"+n,strong);
    }
    if(strong)for(const n of names){
      add(links,n,strong);
      if(site)add(siteLinks,site+"|"+n,strong);
    }
    return {...e,strong,names,site};
  });
  for(const {row,label,name,registered,registrationId,group,brands,strong,names,site,former,signing} of records){
      const canonical=legal(name);
      const candidates=new Set(names.flatMap(n=>[...(links.get(n)||[])]));
      const nearby=new Set(names.flatMap(n=>[...(siteLinks.get(site+"|"+n)||[])]));
      const owners=new Set(names.flatMap(n=>[...(groupLinks.get(identityKey(group)+"|"+n)||[])]));
      const conflictingGroup=(brandGroups.get(canonical)?.size||0)>1;
      if(!strong&&((candidates.size>1&&nearby.size!==1)||(conflictingGroup&&(!group||candidates.size>0&&nearby.size!==1))||(nearby.size===1&&owners.size&&!owners.has([...nearby][0])))){
        unresolved?.push({name,place:row.place,url:row.url});
        excluded.push({name,url:row.url,reason:"共享名称对应多个法人，厂址归属待核"});
        continue;
      }
      const id=strong||(nearby.size===1?[...nearby][0]:candidates.size===1?[...candidates][0]:"operator:"+canonical+(conflictingGroup?"|"+identityKey(group):""));
      let u = units.get(id);
      if (!u) {
        u = {
          names: new Set(),registeredName:"",registrationId:"",brands:new Set(),groups:new Set(),signing:new Set(),
          aliases: new Set(),
          sites: new Map(),
          notes: new Set(),
          refs: new Map(),
        };
        units.set(id, u);
      }
      if(registered&&!u.registeredName)u.registeredName=registered;
      if(registrationId)u.registrationId=registrationId;
      if(group)u.groups.add(group);
      if(signing)u.signing.add(signing);
      if(former){u.aliases.add(former);u.notes.add("历史名称："+former)}
      for(const b of brands){u.brands.add(b);u.aliases.add(b)}
      u.names.add(name);
      if(registered&&key(row.name)!==key(registered)&&key(row.quote).includes(key(row.name)))u.aliases.add(row.name);
      const place=row.place.trim(),plant=row.plant.trim();
      if (
        plant &&
        key(plant) !== key(place.split("/")[0]) &&
        legal(plant) !== canonical
      )
        u.aliases.add(plant);
      if (place || plant) {
        const base = placeKey(place || plant, code);
        let placeId = base;
        // The numbered plant map explicitly distinguishes installations even in the same municipality.
        if (row.locationId && u.sites.has(base))
          placeId = base + "#" + row.locationId;
        const display =
          plant && key(plant) !== key(place.split("/")[0])
            ? [plant, place].filter(Boolean).join(" · ")
            : place || plant;
        if (!u.sites.has(placeId)) u.sites.set(placeId, display);
      }

      u.refs.set(row.url, label);
      u.notes.add(
        label +
          " · " +
          row.quote +
          (row.brands?.length ? " · " + row.brands.join(" / ") : ""),
      );
    }
  const companies: (Company & { alternateNames: string[] })[] = [];
  for (const [id, u] of units) {
    const name = u.registeredName||[...u.names][0];
    const aliases = [...new Set([...u.names, ...u.aliases])].filter(
      (a) => legal(a) !== legal(name),
    );
    const sites = [...u.sites.values()];
    companies.push({
      id:
        code + "-" + createHash("sha256").update(id).digest("hex").slice(0, 20),
      name,
      alternateNames: aliases,
      signingNotes:[...u.signing],registrationId:u.registrationId,sharedNames:[name,...u.brands].filter(v=>(links.get(legal(v))?.size||0)>1||(brandGroups.get(legal(v))?.size||0)>1),
      brandNames:[...u.brands], groupRelations:[...u.groups], registeredName:u.registeredName,
      country,
      countryCode: code,
      industry,
      address: sites.shift() || "",
      sites,
      website: "",
      phones: [],
      emails: [],
      contacts: [],
      developments: [],
      sources: [...u.refs].map(([url, label]) => ({ url, label })),
      notes: [
        ...(aliases.length
          ? ["公开别称、厂名或认证品牌：" + aliases.join("、")]
          : []),
        [...u.refs.values()].every(
          (label) => label.includes("年报") || label.includes("口径"),
        )
          ? "运营状态：名录列厂，当前生产状态待核。"
          : "运营依据见各来源及其资料日期。",
        ...u.notes,
      ],
      completeness: 0,
    });
  }
  if (excluded.length) discoveryTrace("甄别排除", { excluded });
  return companies;
}

export async function discoverOperators(
  country: string,
  industry: string,
  target: number,
  signal: AbortSignal,
  progress: (message: string, done: number, total: number) => void,
): Promise<DiscoverResponse> {
  const plan = planSearch(country, industry);
  if (!plan) throw Error("无法识别国家");
  const sources: { label: string; read: () => Promise<Row[]> }[] = [];
  progress("正在用当地语言定位本次行业的厂站名录、登记与许可来源", 0, 0);
  const [planning, geo] = await Promise.allSettled([
    locateMarketSources(country, industry, signal),
    loadRegions(plan),
  ]);
  signal.throwIfAborted();
  const located: MarketSources =
    planning.status === "fulfilled"
      ? planning.value
      : { language: "", terms: [], code: "", regions: [], sources: [] };
  const fromGeo = geo.status === "fulfilled" ? geo.value : [];
  const regions = fromGeo.length
    ? fromGeo
    : [...new Set(located.regions.map((r) => r.trim()).filter(Boolean))];
  const vocabulary = JSON.stringify({
    language: located.language,
    terms: located.terms,
    activityCode: located.code,
  });
  const guide = (kind: MarketSources["sources"][number]["kind"][]) =>
    JSON.stringify(located.sources.filter((s) => kind.includes(s.kind)));
  const channelIssues = new Map<string, string>();
  const registryLeads: Row[] = [];
  const unverified: { name: string; place: string; url: string }[] = [];
  function researchOperators(
    c: string,
    i: string,
    d: string,
    abort: AbortSignal,
    budget = 4,
  ) {
    return searchVerifiedOperators(c, i, d, abort, budget, (row) =>
      unverified.push(row),
    );
  }
  if (located.sources.length)
    sources.push({
      label: "本轮发现的名录原件",
      read: async () => {
        const result = await readMarketTables(
          country,
          industry,
          located.sources,
          signal,
        );
        const failures = result.pages.filter((p) =>
          p.status.startsWith("读取或解释未完成"),
        );
        if (failures.length || result.pending.length)
          channelIssues.set(
            "本轮发现的名录原件",
            "原件未读完 " +
              failures.length +
              " 页，待翻页 " +
              result.pending.length +
              " 页",
          );
        unverified.push(...result.leads);
        return result.confirmed;
      },
    });
  const seeds = (
    drafts: { name: string; sources: { url: string }[]; notes: string[] }[],
  ) => [
    ...new Map(
      drafts.map((d) => [
        d.name + "|" + (d.sources[0]?.url || ""),
        [d.name, d.sources[0]?.url,...d.notes.filter(n=>n.startsWith("厂站原名："))],
      ]),
    ).values(),
  ];
  async function checkSeedGroups(
    label: string,
    candidates: (string | undefined)[][],
    direction: string,
  ) {
    const batches = [];
    for (let i = 0; i < candidates.length; i += 32)
      batches.push(candidates.slice(i, i + 32));
    if (!batches.length) batches.push([]);
    const found = await Promise.allSettled(
      batches.map((entries) =>
        researchOperators(
          country,
          industry,
          direction +
            " Source-discovery leads from this run: " +
            JSON.stringify(entries),
          signal,
        ),
      ),
    );
    signal.throwIfAborted();
    const rows = found.flatMap((r) =>
      r.status === "fulfilled" ? r.value : [],
    );
    discoveryTrace("外部目录线索复查", {
      candidates: candidates.length,
      batches: batches.length,
      failed: found.filter((r) => r.status === "rejected").length,
    });
    if (found.every((r) => r.status === "rejected"))
      throw Error("目录线索复查没有有效回执");
    if (found.some((r) => r.status === "rejected"))
      channelIssues.set(label, "部分候选批次未完成");
    return rows;
  }
  sources.push({
    label: "企业库、百科与地图交叉核验",
    read: async () => {
      const [directory, map] = await Promise.all([
        discoverDirectory(plan, target),
        searchOverpass(plan),
      ]);
      signal.throwIfAborted();
      const candidates = seeds([...directory.drafts, ...map]);
      return checkSeedGroups(
        "企业库、百科与地图交叉核验",
        candidates,
        "Verify companies from business directories, encyclopedia categories and maps. Confirm local operation and sector; recover the actual operator of each named facility.",
      );
    },
  });
  const addSearch = (label: string, instructions: string) =>
    sources.push({
      label,
      read: () => researchOperators(country, industry, instructions, signal),
    });
  addSearch(
    "全国厂级名录与年报",
    "Local terminology: " +
      vocabulary +
      ". Start from this run's live source discovery: " +
      guide(["census"]) +
      ". Open the numbered plant table, map legend or appendix, including subsequent pages. Extract each plant, operating entity and location. Keep publisher, reference year and plant versus group scope in the evidence; trace site brands to the operating entity. If the proposed document is unusable, locate an independent census.",
  );
  addSearch(
    "认证与运营许可",
    "Local terminology: " +
      vocabulary +
      ". Inspect the actual product certificates and environmental operating licences found this run: " +
      guide(["certificate", "permit"]) +
      ". Identify local manufacturers, non-members and independent sites; separate registered addresses and distribution facilities from manufacturing sites.",
  );
  sources.push({
    label: "按行业代码追查法人",
    read: async () => {
      const rows = await researchOperators(
        country,
        industry,
        "Use this national activity classification and the local register or sector directory: " +
          vocabulary +
          " " +
          guide(["register"]) +
          ". Inspect entries under the industry code. Cross-check production with a dated licence, facility register, certification or operator disclosure. Include less visible legally distinct producers; return the operator's local name, trade name and the production evidence URL.",
        signal,
      );
      registryLeads.push(...rows);
      return rows;
    },
  });
  sources.push({
    label: "行业厂站底表与官网",
    read: async () => {
      const base = await discoverIndustryBase(plan, target);
      signal.throwIfAborted();
      const operators = new Map<string, (typeof base.drafts)[number]>();
      for (const d of base.drafts) {
        const name =
          d.notes.find((n) => n.startsWith("运营方："))?.slice(4) || d.name;
        const prior=operators.get(name);
        if (!prior) operators.set(name, { ...d, name,notes:[...d.notes] });
        else prior.notes.push(...d.notes.filter(n=>n.startsWith("厂站原名：")));
      }
      return checkSeedGroups(
        "行业厂站底表与官网",
        seeds([...operators.values()]),
        "Check facility inventories against independent original sources and official plant lists. Distinguish current operating entities from former owners and parent groups.",
      );
    },
  });
  const regionBatches = regions.length
    ? Array.from({ length: Math.ceil(regions.length / 4) }, (_, i) =>
        regions.slice(i * 4, i * 4 + 4),
      )
    : [[]];
  for (const areas of regionBatches) {
    const label = "分区补漏 " + (areas.join("、") || country);
    sources.push({
      label,
      read: () =>
        researchOperators(
          country,
          industry,
          "Run two distinct local-language queries for EACH listed area: (1) producer / factory / processing-site synonyms, (2) operating permits, new or reopened factories and ownership changes. Search named subregions where no administrative list was available. Verify any project or news lead against an operating entity. Scope: " +
            JSON.stringify(areas) +
            "; vocabulary: " +
            vocabulary,
          signal,
          Math.max(4, areas.length * 2),
        ),
    });
  }
  let done = 0;
  progress("读取行业底表，并行查找各地运营企业", 0, sources.length);
  const batches = await Promise.all(
    sources.map(async ({ label, read }) => {
      const started = Date.now();
      let rows: Row[] = [],
        ok = true,
        detail = "";
      try {
        rows = await read();
      } catch (e) {
        signal.throwIfAborted();
        ok = false;
        detail = e instanceof Error ? e.message : "未完成";
      }
      if (channelIssues.has(label)) {
        ok = false;
        detail = channelIssues.get(label)!;
      }
      const seconds = Math.round((Date.now() - started) / 1000);
      const report = {
        source: label,
        ok,
        count: rows.length,
        detail: ok
          ? `读取 ${rows.length} 条企业/厂址记录，用时 ${seconds} 秒`
          : `来源未完成 · ${detail}`,
      };
      progress(
        `发现渠道 ${++done}/${sources.length} · ${label} · ${report.detail}`,
        done,
        sources.length,
      );
      return { label, rows, report };
    }),
  );
  signal.throwIfAborted();
  if (
    batches.every((b) => !b.report.ok && !b.rows.length) &&
    !unverified.length &&
    !located.sources.length
  )
    throw Error("所有发现渠道均未返回有效回执");
  const preliminary = collectOperators(
    batches,
    plan.country.zh,
    plan.country.iso2,
    industry,
    unverified,
  );
  if (
    (preliminary.length < target || unverified.length>0) &&
    (preliminary.length || unverified.length || located.sources.length)
  ) {
    const nameOnly = (c:Pick<Company,"name"|"brandNames"|"registeredName"> & Partial<Row>) =>
      [...new Set([...identityTerms(c),c.brandName,c.alias,c.formerName,c.groupRelation].filter(Boolean))].join(" / ");
    const emptyAreas = batches
      .filter((b) => b.label.startsWith("分区") && !b.rows.length)
      .map((b) => b.label);
    const direction =
      "Recheck ambiguous brands, parent groups, former names and facility names using each site's permit holder or registered operator. Do not assume a covered group means all local subsidiaries were found. Gap review after the initial search. Prioritize uncovered regions, non-members, independent small plants, operators newly licensed, leases, renamings and acquisitions. Use local government gazettes, certification updates, project news and operators' own facilities to confirm who operates today. Search outside the existing list. Already discovered in THIS run: " +
      JSON.stringify(preliminary.map(nameOnly)) +
      "; registry-verified names: " +
      JSON.stringify(registryLeads.map(nameOnly)) +
      "; zero-result or unread areas: " +
      JSON.stringify(emptyAreas) +
      "; unconfirmed registration or rejected-source leads for targeted rechecking with INDEPENDENT production evidence: " +
      JSON.stringify([
        ...new Map(
          unverified.map((r) => [key(r.name) + "|" + key(r.place), r]),
        ).values(),
      ]) +
      "; local terms: " +
      vocabulary;
    const label = "独立企业与运营变更补漏";
    const total = sources.length + 1;
    progress("正在交叉核对名录外企业与运营方变更", done, total);
    try {
      const rows = await researchOperators(
        country,
        industry,
        direction,
        signal,
      );
      batches.push({
        label,
        rows,
        report: {
          source: label,
          ok: true,
          count: rows.length,
          detail: "按本轮缺口补查，返回 " + rows.length + " 条有来源记录",
        },
      });
    } catch (e) {
      signal.throwIfAborted();
      batches.push({
        label,
        rows: [],
        report: { source: label, ok: false, count: 0, detail: String(e) },
      });
    }
    progress(
      "发现渠道 " + ++done + "/" + total + " · 完成覆盖复查",
      done,
      total,
    );
  }
  if (planning.status === "rejected" || !located.sources.length)
    batches.push({
      label: "寻找本地权威来源",
      rows: [],
      report: {
        source: "寻找本地权威来源",
        ok: false,
        count: 0,
        detail: "未得到有联网回执的来源计划，已按通用渠道独立补查",
      },
    });
  const all = collectOperators(
    batches,
    plan.country.zh,
    plan.country.iso2,
    industry,
  );
  const companies = all.slice(0, target);
  discoveryTrace("发现名单归并与截取", {
    target,
    identified: all.length,
    operators: all.map((c, i) => ({
      id: c.id,
      name: c.name,
      aliases: c.alternateNames,registeredName:c.registeredName,registrationId:c.registrationId,brands:c.brandNames,groups:c.groupRelations,shared:c.sharedNames,
      inDelivery: i < target,
    })),
  });
  const sites = companies.reduce(
    (n, c) => n + Number(Boolean(c.address)) + c.sites.length,
    0,
  );
  const description = `第一阶段已保存 ${companies.length} 家运营主体、${sites} 条厂址记录。共识别 ${all.length} 家，任务目标 ${target} 家。`;
  const failed = batches.filter((b) => !b.report.ok).length;
  const interpretation =
    description + (failed ? ` 有 ${failed} 个渠道未完成，覆盖仍有缺口。` : "");
  const workflow = idleWorkflow()
    .filter((n) =>
      ["trigger", "find-gem", "exhaust", "qualify", "merge", "write"].includes(
        n.id,
      ),
    )
    .map((n) => ({
      ...n,
      status: (n.id === "exhaust" && failed ? "failed" : "done") as
        "done" | "failed",
      detail:
        n.id === "find-gem"
          ? batches
              .map((b) => b.label + " " + b.rows.length + " 条")
              .join(" · ")
          : interpretation,
    }));
  return {
    companies,
    reports: batches.map((b) => b.report),
    workflow,
    dropped: 0,
    resolved: {
      countryZh: plan.country.zh,
      countryEn: plan.country.en,
      countryFr: plan.country.fr,
      countryCode: plan.country.iso2,
      industry,
      terms: plan.terms,
      interpretation,
    },
  };
}
