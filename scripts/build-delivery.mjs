import { build } from "esbuild";
import postcss from "postcss";
import tailwind from "@tailwindcss/postcss";
import { readFile, writeFile, mkdir } from "node:fs/promises";
import { resolve, dirname } from "node:path";

const source = resolve("global-engine/vendor/global-customer-explore/src");
const component = resolve(source, "components/workbench.tsx");
const portrait = resolve("global-engine/upstream/lib/portrait.ts");
const production = { "process.env.NODE_ENV": '"production"' };
const { companies: companyConcurrency } = JSON.parse(await readFile("global-engine/concurrency.json", "utf8"));
const bundle = {
  bundle: true,
  minify: true,
  jsx: "automatic",
  alias: { "@": source },
  define: production,
};
await mkdir("global-engine/native-build", { recursive: true });

// Observe the original controller at React commit boundaries. The desktop view consumes
// those states and forwards actions to the durable queue. Neither build edits vendor files.
function hostBridge(executor) {
  return {
    name: "workbench-host",
    setup(api) {
      api.onLoad(
        { filter: /[\\/]components[\\/]workbench\.tsx$/ },
        async (args) => {
          let s = await readFile(args.path, "utf8");
          if (executor) {
            for (const size of [4, 2]) {
              const pool = "await Promise.all([" + Array(size).fill("worker()").join(", ") + "])";
              if (!s.includes(pool)) throw Error("Unknown company worker pool");
              s = s.replace(pool, `await Promise.all(Array.from({ length: ${companyConcurrency} }, () => worker()))`);
            }
          }
          const marker = "  const visible = useMemo(";
          if (!s.includes(marker))
            throw Error("Unknown upstream workbench contract");
          const hook = executor
            ? "useEffect(()=>{window.nativeSnapshot={phase,status,error,doneCount,fillTotal,workflow,interpretation,createdAt};},[phase,status,error,doneCount,fillTotal,workflow,interpretation,createdAt]);"
            : `useEffect(()=>{if(!desk.snapshot)return; const s=desk.snapshot;
            setRows(s.rows); rowsRef.current=s.rows; setReports(s.reports);setInterpretation(s.interpretation);
            setWorkflow(s.workflow);setPhase(s.phase);setFilling(s.phase==="filling");setFillTotal(s.fillTotal);
            setDoneCount(s.doneCount);setStatus(s.status);setError(s.error||"");setIndustry(s.industry);
          },[desk.snapshot]);`;
          s = s.replace(marker, hook + "\n" + marker);
          if (!executor) {
            s = s.replace("function Workbench()", "function Workbench({desk})");
            s=s.replace('disabled={phase !== "done" || filling || !rows.some((row) => needsContactFill(row))}', 'disabled={desk?.discoveryOnly || phase !== "done" || filling || !desk?.canFill}').replace('{filling ? "正在补齐" : "补齐联系人"}','{desk?.discoveryOnly ? "等待名单确定" : filling ? "正在补齐" : "补齐联系人"}');
            const flowStart=s.indexOf("<WorkflowStrip");
            const flowEnd=s.indexOf("/>",flowStart);
            if(flowStart<0||flowEnd<0)throw Error("Unknown workflow strip");
            s=s.slice(0,flowStart)+"{desk.stageStrip ?? ("+s.slice(flowStart,flowEnd+2)+")}"+s.slice(flowEnd+2);
            const statusLine = '<p className="text-sm text-muted-foreground">{status}</p>';
            const progressStart = s.indexOf('{phase === "enriching" || phase === "filling" ? (');
            const progressEnd = s.indexOf('{error ? (', progressStart);
            if (!s.includes(statusLine) || progressStart < 0 || progressEnd < 0)
              throw Error("Unknown task progress layout");
            s = (s.slice(0, progressStart) + s.slice(progressEnd))
              .replace(statusLine, '<p className="text-sm text-muted-foreground">{desk.snapshot?.status ?? status}</p>{desk.stageMeter}');
            for (const [field, setter] of [["country","setCountry"],["industry","setIndustry"]]) {
              const input = new RegExp('(<Input\\s+id="' + field + '"[\\s\\S]*?/>)');
              if (!input.test(s)) throw Error("Unknown upstream create field " + field);
              s = s.replace(input, '<div className="picker-field">$1{desk?.picker?.("' +
                field + '",' + setter + ',running)}</div>');
            }
            s = s.replace('const [selectedId, setSelectedId] = useState("")', 'const [selectedId, setSelectedId] = useState(desk?.initialCompanyId || "")')
              .replace('document.getElementById("company-detail")?.scrollIntoView', 'document.getElementById("delivery")?.shadowRoot?.getElementById("company-detail")?.scrollIntoView')
              .replace("}, [selectedId])", "}, [selected?.id])");
            const searchInput = /<Input\s+value=\{query\}[\s\S]*?aria-label="在结果中查找"[\s\S]*?\/>/;
            if (!searchInput.test(s)) throw Error("Unknown results search field");
            s = s.replace('const [query, setQuery] = useState("")', 'const [query, setQuery] = useState("")\n  const resultSearch = useRef<HTMLInputElement>(null)')
              .replace(searchInput, `<search aria-label="筛选本次调查结果" className="flex items-center gap-2">
                  <Input ref={resultSearch} id="result-search" name="q" value={query}
                    onChange={(event) => setQuery(event.target.value)}
                    placeholder="按品牌、集团、登记主体、联系人或厂址查找" aria-label="在结果中查找"
                    spellCheck={false} className="h-10 min-w-0 sm:w-64" />
                  {query.trim() && (
                    <Button type="button" variant={visible.length ? "outline" : "default"} className="h-10 shrink-0"
                      onClick={() => { setQuery(""); resultSearch.current?.focus(); }}>
                      显示全部 {rows.length} 家
                    </Button>
                  )}
                </search>`)
              .replace('<span>当前显示 {visible.length} 家</span>', '<span role="status" className="font-semibold">筛选结果 {visible.length} / {rows.length} 家</span>')
              .replace("名单里没有这家", "当前筛选没有匹配结果")
              .replace("没有和「{query.trim()}」对得上的公司、联系人或厂址。换一个名字再查，或清空搜索看全部 {rows.length} 家。", "「{query.trim()}」匹配到 0 家。本次已有 {rows.length} 家，点击搜索框旁的「显示全部」即可查看。")
              .replace(/\s*<Button type="button" variant="outline" className="mt-4 h-10" onClick=\{\(\) => setQuery\(""\)\}>\s*清空搜索\s*<\/Button>/, "");
            s = s.replace("matchesLeadQuery(row, query)", "matchesLeadQuery({...row, notes: [...row.notes, ...(row.alternateNames||[]), ...(row.brandNames||[]), ...(row.groupRelations||[]),...(row.signingNotes||[]),row.registeredName||'',row.registrationId||'']}, query)");
            const tableStart = s.indexOf('<div className="hidden overflow-x-auto rounded-xl border bg-card md:block">');
            const detailStart = s.indexOf("{selected ? <CompanyDetail company={selected} /> : null}", tableStart);
            if (tableStart < 0 || detailStart < 0) throw Error("Unknown upstream results table");
            const results = resolve("global-engine/results-table.tsx");
            s = 'import { GroupedResults, displayCompany } from ' + JSON.stringify(results) + ';\n' +
              s.slice(0, tableStart) + '<GroupedResults query={query} rows={visible} selectedId={selectedId} onSelect={setSelectedId} />\n' +
              s.slice(detailStart).replace("company={selected}", "company={displayCompany(selected)}");
            s = s.replace("resultSummary(rows)", "resultSummary(rows.map(displayCompany))")
              .replace("{summary.reach} 家有关键人电话/邮箱","{desk.directCount} 家有本人工作直联");
            s='import {identityLabels,identityCells} from '+JSON.stringify(resolve("global-engine/lib/company-identity.ts"))+';\n'+s.replace("{company.name}</h2>",'{identityCells(company)[0]}</h2>{identityCells(company).slice(1).map((v,i)=><p key={i}>{identityLabels[i+1]}　{v||"—"}</p>)}');
            const detailFields = '<div className="mt-4 grid gap-4 md:grid-cols-2">';
            if (!s.includes(detailFields)) throw Error("Unknown upstream company details");
            s = 'import { companyOverview, recentDevelopments } from ' + JSON.stringify(portrait) + ';\n' +
              s.replace(detailFields, '<div className="mt-4"><h3 className="text-sm font-medium">企业画像</h3><p className="mt-1 text-sm leading-6">{companyOverview(company) || "暂无已记录的公司概况。"}</p></div>' + detailFields)
                .replace("company.developments.length === 0", "developments.length === 0")
                .replace("company.developments.map((item)", "developments.map((item)")
                .replace('function CompanyDetail({ company }: { company: Row }) {', 'function CompanyDetail({ company }: { company: Row }) {\n  const developments = recentDevelopments(company.developments);')
                .replace("近四年没有检索到可引用的公开报道。", "近四年暂无已记录的关键动态。");
            for (const [name, action] of Object.entries({
              start: "submit(country,industry,limit)",
              stop: "cancel()",
              fillMissing: "fill()",
              download: "download()",
            })) {
              const match = new RegExp("(function " + name + "\\(\\) \\{)");
              if (!match.test(s))
                throw Error("Missing upstream action " + name);
              s = s.replace(
                match,
                "$1\n    if(desk) return desk." + action + ";",
              );
            }
          }
          return { contents: s, loader: "tsx", resolveDir: dirname(component) };
        },
      );
    },
  };
}

const portraitExport = {
  name: "company-portrait-export",
  setup(api) {
    api.onLoad({ filter: /[\\/]lib[\\/]portrait\.ts$/ }, ({ path }) => {
      if (path !== resolve(source, "lib/portrait.ts")) return;
      return { contents: "export { companyPortrait } from " + JSON.stringify(portrait), loader: "ts" };
    });
    api.onLoad({ filter: /[\\/]lib[\\/]excel\.ts$/ }, async ({ path }) => {
      if (path !== resolve(source, "lib/excel.ts")) return;
      const original = await readFile(path, "utf8");
      return {
        contents: 'import {identityLabels,identityCells} from '+JSON.stringify(resolve("global-engine/lib/company-identity.ts"))+';\n'+original
          .replaceAll('"公司名称",','...identityLabels,')
          .replaceAll('company.name,','...identityCells(company),')
          .replace('[6, 28, 14, 14,','[6, 32, 38, 44, 14, 14,')
          .replaceAll('[28, 14,','[32, 38, 44, 14,')
          .replace("added.height = 32", 'if (!headers.includes("企业画像")) added.height = 32')
          .replace("companyPortrait(company) || join(news)", "companyPortrait(company)"),
        loader: "ts",
        resolveDir: dirname(path),
      };
    });
  },
};

const contactEvidence = {
  name: "workbench-contact-evidence",
  setup(api) {
    api.onLoad({ filter: /[\\/]mining[\\/]reach\.ts$/ }, ({ path }) => {
      if (path !== resolve(source, "lib/mining/reach.ts")) return;
      return { contents: "export * from " + JSON.stringify(resolve("global-engine/lib/mining/reach.ts")), loader: "ts" };
    });
    api.onLoad({ filter: /[\\/]mining[\\/]enrich\.ts$/ }, async ({ path }) => {
      if (path !== resolve(source, "lib/mining/enrich.ts")) return;
      const original = await readFile(path, "utf8");
      const start = original.indexOf("    const packet = (hits || []).map(");
      const end = original.indexOf("    if (company.phones.length > beforePhone", start);
      if (start < 0 || end < 0) throw Error("Unknown upstream company search contract");
      const newsStart = original.indexOf("    for (const term of [", end);
      const newsEnd = original.indexOf("\n  }\n\n  const newsStep", newsStart);
      if (newsStart < 0 || newsEnd < 0) throw Error("Unknown upstream news contract");
      const publicNews = `    const news = await deepseekSearch(clipQuery(\`"\${query}" \${company.country} recent projects investment news\`), 5)
    for (const item of news || []) {
      const date = item.date
      const split = splitHeadline(item.title)
      if (!date || !withinRecentYears(date) || !split.title.toLowerCase().includes(token)) continue
      company.developments.push({ date: formatNewsDate(date), title: split.title, publisher: split.publisher, url: item.url })
      rememberSource(company, "企业动态", item.url)
    }`;
      const guarded = `    for (const hit of hits || []) {
      if (!officialWebsite(company.website) && related({ name: company.name, website: "" }, hit)
        && possibleHomepage(operator, hit.url) && officialWebsite(hit.url)) {
        company.website = publicHttpUrl(hit.url);
        allowWebsite(company.website);
      }
      const website = officialWebsite(company.website);
      applyHit(company, hit, website);
      if (website && sourceHost(website) === sourceHost(hit.url)) {
        keepPassage([hit.title, hit.snippet, hit.summary, hit.content].filter(Boolean).join("\\n"));
        rememberSource(company, "公司网页", hit.url);
      }
    }
`;
      return {
        contents: "import {applyHit, possibleHomepage, related} from " + JSON.stringify(resolve("global-engine/lib/mining/attribution.ts")) + ";\n" +
          "import {isNamedPerson} from " + JSON.stringify(resolve("global-engine/lib/contact-quality.ts")) + ";\n" +
          "import {officialWebsite, sourceHost} from " + JSON.stringify(resolve("global-engine/upstream/lib/site.ts")) + ";\n" +
          (original.slice(0, start) + guarded + original.slice(end, newsStart) + publicNews + original.slice(newsEnd))
            .replace("dedupeContacts(company.contacts).slice(0, 5)", "dedupeContacts(company.contacts.filter(contact => isNamedPerson(contact.name))).slice(0, 5)"),
        loader: "ts",
        resolveDir: dirname(path),
      };
    });
  },
};
const researchBridge = {
  name: "workbench-research-executor",
  setup(api) {
    const executor = JSON.stringify(resolve("global-engine/research-executor.ts"));
    api.onLoad({ filter: /[\\/]api[\\/](enrich|contacts)[\\/]route\.ts$/ }, async ({ path }) => {
      const limit = path === resolve(source, "app/api/enrich/route.ts") ? 4
        : path === resolve(source, "app/api/contacts/route.ts") ? 2 : null;
      if (limit === null) return;
      const original = await readFile(path, "utf8");
      if (!original.includes(`if (active < ${limit})`)) throw Error("Unknown company route limit");
      return { contents: original.replace(`if (active < ${limit})`, `if (active < ${companyConcurrency})`), loader: "ts", resolveDir: dirname(path) };
    });
    api.onLoad({ filter: /[\\/]mining[\\/](deepseek|linkedin|read|screen|reach)\.ts$/ }, async ({ path }) => {
      const name = path.split(/[\\/]/).at(-1);
      const localReach = resolve("global-engine/lib/mining/reach.ts");
      if (path !== localReach && path !== resolve(source, "lib/mining", name)) return;
      const original = (await readFile(path, "utf8")).replace(/\r\n/g, "\n");
      let contents = original;
      if (name === "deepseek.ts") {
        const start = contents.indexOf("export async function deepseekSearch(");
        const end = contents.indexOf("const CEMENT_PHRASES", start);
        if (start < 0 || end < 0) throw Error("Unknown search contract");
        contents = contents.slice(0, start) + contents.slice(end);
        contents = 'import {searchWeb as deepseekSearch} from ' + executor + ';\nexport {searchWeb as deepseekSearch} from ' + executor + ';\n' + contents;
        const workers = contents.indexOf("  const hits: SearchHit[] = []", contents.indexOf("export async function searchQueryList"));
        const next = contents.indexOf("  const seen = new Set<string>()", workers);
        if (workers < 0 || next < 0) throw Error("Unknown search batch contract");
        contents = contents.slice(0, workers) + `  signal?.throwIfAborted()
  const pages = await Promise.all(queries.map(query => deepseekSearch(query, 15, false)))
  signal?.throwIfAborted()
  const hits = pages.flatMap(page => page || [])
  const failed = pages.filter(page => page === null).length
` + contents.slice(next);
        const guard = contents.indexOf("  if (!process.env.DEEPSEEK_API_KEY");
        if (guard < 0) throw Error("Unknown general search contract");
        contents = contents.slice(0, guard) + contents.slice(contents.indexOf("  const pages =", guard));
        contents = contents.replaceAll("DeepSeek 搜索", "网页搜索").replace("用同一个 DeepSeek 密钥补充", "补充");
      } else if (name === "linkedin.ts") {
        contents = contents.replace(" || !process.env.DEEPSEEK_API_KEY?.trim()", "");
      } else if (name === "reach.ts") {
        if (path === localReach) {
          for (const name of ["read", "deepseek"]) {
            contents = contents.replace(`"./${name}"`, JSON.stringify(resolve(source, "lib/mining", name + ".ts")));
          }
        }
        contents = contents.replace(
          "for(const query of queries){\n    const hits=await deepseekSearch(clipQuery(query),8,true)",
          "const pages=await Promise.all(queries.map(query=>deepseekSearch(clipQuery(query),8,true)))\n  for(const hits of pages){",
        );
      } else {
        const screening = name === "screen.ts";
        const start = contents.indexOf("async function complete(");
        const prompt = contents.match(/role: "system",\s*content:\s*("(?:[^"\\]|\\.)*")/);
        const end = contents.indexOf(screening ? "function packet(" : "export async function readCompanyPages(", start);
        if (start < 0 || end < 0 || !prompt) throw Error("Unknown model analysis contract");
        contents = contents.slice(0, start) + contents.slice(end);
        contents = 'import {completeResearch} from ' + executor + ';\n' + contents;
        const call = contents.indexOf(screening ? "        const content =" : "    const content =");
        const after = contents.indexOf(screening ? "        dropped.push" : "    if (!content)", call);
        if (call < 0 || after < 0) throw Error("Unknown model invocation contract");
        contents = contents.slice(0, call) + (screening
          ? "        const content = await completeResearch('screen', " + prompt[1] + ", body, signal)\n"
          : "    const content = await completeResearch('extract', " + prompt[1] + ", packet.slice(0, 14000))\n") + contents.slice(after);
        if (screening) {
          contents = contents.replace('import { readerProvider } from "./read"\n', "")
            .replace("  const provider = readerProvider()\n", "")
            .replace("if (!provider || companies.length === 0) return { kept: companies, removed: 0, skipped: !provider }",
              "if (companies.length === 0) return { kept: companies, removed: 0, skipped: false, failedBatches: 0 }")
            .replace("skipped: boolean }>", "skipped: boolean; failedBatches: number }>")
            .replace("let cursor = 0", "let cursor = 0\n  let failedBatches = 0")
            .replace("Math.min(2, batches.length)", `Math.min(${companyConcurrency}, batches.length)`)
            .replace("} catch (error) {\n        if", "} catch (error) {\n        failedBatches += 1\n        if")
            .replace("skipped: false }", "skipped: false, failedBatches }");
        } else {
          contents = contents.replace('const provider = readerProvider(env)', 'const provider = "executor"')
            .replace('provider: "deepseek" | "glm" | ""; facts', 'provider: "executor" | ""; facts');
        }
      }
      if (contents === original && name !== "reach.ts") throw Error("Research bridge did not update " + name);
      return { contents, loader: "ts", resolveDir: dirname(path) };
    });
    api.onLoad({filter:/[\\/]mining[\\/]deep\.ts$/}, async ({path})=>{
      const text=await readFile(path,"utf8");
      return {contents:text.replace(/return await loadRegionNames\(plan\)\s*} catch \{\s*return \[\]/, "return await loadRegionNames(plan)\n  } catch {\n    return fallbackRegions(plan)"),loader:"ts",resolveDir:dirname(path)};
    });
    api.onLoad({ filter: /[\\/]mining[\\/]discover\.ts$/ }, async ({ path }) => {
      if (path !== resolve(source, "lib/mining/discover.ts")) return;
      const original = (await readFile(path, "utf8")).replace(/\r\n/g, "\n");
      const coverage = 'source: "多轮搜索复查",\n      ok: true,\n      count: reviewCompanies';
      const screening = 'source: "模型甄别",\n    ok: true,';
      if (!original.includes(coverage) || !original.includes(screening)) throw Error("Unknown upstream discovery report");
      return {
        contents: 'import {researchBlocked} from ' + executor + ';\n' +
          original.replace('if (!process.env.DEEPSEEK_API_KEY?.trim()) {', 'if (researchBlocked()) {')
            .replaceAll('未配置 DeepSeek', '研究执行器暂不可用')
            .replace('公开名录读完后，用 DeepSeek 网页搜索补公司。同一个密钥，不另接搜索服务。', '公开名录读完后，继续通过网页搜索补充企业线索。')
          .replace(coverage, coverage.replace("ok: true", "ok: foundFailed === 0"))
          .replace(screening, screening.replace("ok: true", "ok: screened.failedBatches === 0"))
          .replace(': removedByModel > 0\n        ?', ': screened.failedBatches > 0\n        ? `模型甄别有 ${screened.failedBatches} 批未获有效回执。已剔除 ${removedByModel} 条，其余保留待核。`\n        : removedByModel > 0\n        ?'),
        loader: "ts",
        resolveDir: dirname(path),
      };
    });
  },
};
await build({
  ...bundle,
  stdin: {
    contents:
      'import {createRoot} from "react-dom/client";import {Workbench} from "@/components/workbench";createRoot(document.getElementById("native")).render(<Workbench/>);',
    loader: "tsx",
    resolveDir: process.cwd(),
  },
  plugins: [hostBridge(true)],
  outfile: "global-engine/native-build/controller.js",
});
await build({
  ...bundle,
  entryPoints: ["global-engine/native-view.jsx"],
  plugins: [hostBridge(false)],
  outfile: "global-engine/web/delivery.js",
});
await build({
  bundle: true,
  alias: { "@": source },
  platform: "node",
  format: "cjs",
  plugins: [portraitExport, contactEvidence, researchBridge],
  external: ["next/server", "exceljs", "cheerio","pdfjs-dist/*"],
  stdin: {
    contents:
      'export {allowWebsite} from "@/lib/http";\n' +
      'export {discoverOperators} from "./global-engine/operator-discovery";\n' +
      'export {watchSearch} from "./global-engine/events";\n' +
      'export {configureResearch,researchBlocked,withCompanyResearch,researchKeyRoles} from "./global-engine/research-executor";\n' +
      ["discover", "enrich", "contacts", "export"]
        .map(
          (n) =>
            "export { POST as " +
            (n === "export" ? "exportFile" : n) +
            ' } from "@/app/api/' +
            n +
            '/route";',
        )
        .join("\n"),
    resolveDir: process.cwd(),
  },
  outfile: "global-engine/native-build/routes.cjs",
});
const from = resolve("global-engine/upstream/theme.css");
const css = await postcss([tailwind({ base: source, optimize: true })]).process(
  await readFile(from, "utf8"),
  { from },
);
await writeFile("global-engine/web/delivery.css", css.css);
