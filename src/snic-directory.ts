import { execFile } from "node:child_process";
import { access } from "node:fs/promises";
import { join, resolve } from "node:path";
import { z } from "zod";
import { legalName } from "./company-identity";
import type { ResearchInput } from "./domain";
import { readSmallPublicHtml } from "./evidence";
import { protectResearchValue } from "./research-privacy";

const source = "https://snic.org.br/fabricas-localizacoes.php";
const rowsSchema = z.array(z.object({
  label: z.string().trim().min(2).max(100),
  anchor: z.string().regex(/^#[a-z][\w-]*$/i),
  quote: z.string().trim().min(6).max(180),
})).max(250);
type Row = z.infer<typeof rowsSchema>[number];

export function isBrazilCementCatalog(input: ResearchInput) {
  const scope = input.type || input.notes.replace(/(?:不查|不含|排除|不找|不考虑)\s*(?:当地|巴西)?\s*水泥(?:厂|(?:生产|制造|粉磨)(?:企业|工厂|商|厂商))/gu, "");
  return input.mode === "discover" && /^(?:巴西|brasil|brazil)$/iu.test(input.country) &&
    /水泥厂|水泥(?:生产|制造|粉磨)(?:企业|工厂|商|厂商)|(?:produtores?|fabricantes?|f[aá]bricas?) de cimento/iu.test(scope);
}

export function catalogLeads(rows: Row[], known: string[]) {
  const covered = new Set(known.map(legalName));
  const groups = new Map<string, { row: Row; sites: Set<string> }>();
  for (const row of rows) {
    const key = legalName(row.label);
    if (!key || covered.has(key)) continue;
    let group = groups.get(key);
    if (!group) groups.set(key, group = { row, sites: new Set() });
    group.sites.add(row.quote);
  }
  return [...groups.values()].sort((a, b) => a.sites.size - b.sites.size)
    .map(({ row, sites }) => ({ label: row.label, sourceUrl: source + row.anchor, sites: [...sites].slice(0, 4) }));
}

export async function readSnicCatalog(signal: AbortSignal) {
  if (process.env.RESEARCH_SNIC_DIRECTORY !== "1") return [];
  const deps = resolve("data/tools/scrapling");
  try { await access(join(deps, "scrapling", "__init__.py")); }
  catch { return []; }
  const deadline = AbortSignal.any([signal, AbortSignal.timeout(8000)]);
  const html = await readSmallPublicHtml(source, deadline);
  const env: NodeJS.ProcessEnv = { ...process.env, PYTHONPATH: deps, PYTHONNOUSERSITE: "1" };
  delete env.AGICO_RUNNER_TOKEN;
  const stdout = await new Promise<string>((resolve, reject) => {
    const child = execFile(process.env.PYTHON || "python", ["scripts/snic-directory.py"], {
      windowsHide: true, signal: deadline, maxBuffer: 130_000,
      env,
    }, (error, output) => error ? reject(error) : resolve(output));
    child.stdin?.on("error", reject);
    child.stdin?.end(html);
  });
  return rowsSchema.parse(protectResearchValue(JSON.parse(stdout)));
}
