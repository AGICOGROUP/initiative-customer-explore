import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import type { Finding } from "./company-follow-up-protocol";
import { hostname } from "./company-identity";
import { sameBusinessHost } from "./customer-summary";
import type { Dossier } from "./domain";
import type { PublicPage } from "./evidence";

const root = new URL("../.agents/skills/key-role-explore/", import.meta.url);
const template = new URL("references/workbench-prompt.md", root);
const validator = new URL("scripts/validate_output.py", root);
export type ReceiptStage = "provider-envelope" | "provider-status" | "provider-content" |
  "response-json" | "response-schema" | "company-binding" | "source-binding" | "python-validator";
export class KeyRoleReceiptError extends Error {
  constructor(readonly stage: ReceiptStage, readonly detail: string) {
    super("key-role-explore [" + stage + "] " + detail);
  }
}
const originResources = {
  "SKILL.md": "8b098191db75998f7aba2415b8b29dac0d885ea89407b111a767a1592edefc64",
  "references/subagent-prompt.md": "99496a910e1c7787f822c0011fa4d8568844dbf6d10b48e7f37af061986c651a",
  "references/schema.json": "4aa515a63e560f961717ea18ccd012bafea7f6a5e41e252b030e8c6cc889778b",
};
const sha256 = (content: string | Buffer) => createHash("sha256").update(content).digest("hex");
const citation = z.object({
  source_id: z.number().int().min(1).max(12),
  quote: z.string().trim().min(8).max(1000),
  entity_quote: z.string().trim().min(3).max(650),
}).strict();
const cited = citation.extend({ value: z.string().trim().min(3).max(160) });
const identity = citation.extend({
  rank: z.number().int().min(1).max(2),
  name: z.string().trim().min(2).max(160),
  title_raw: z.string().trim().min(2).max(180),
  source_url: z.string().max(2000),
});
const contact = identity.extend({
  contact_method_kind: z.enum(["direct", "role", "routing", "generic"]),
  routing_instruction: z.string().max(240).nullable(),
  phone: cited.nullable(),
  email: cited.nullable(),
});
const entry = z.object({
  company_id: z.string().min(1).max(128),
  input_index: z.number().int().min(0).max(7),
  company_name: z.string().min(1).max(300),
  website: cited.nullable().optional(),
  company_email: cited.nullable().optional(),
  contacts: z.array(contact).max(2),
  named_leads: z.array(identity).max(2),
  gaps: z.array(z.string().max(300)).max(10),
  sources: z.array(z.string().max(2000)).max(12),
}).strict();
const contract = z.array(entry).min(1).max(8);
const providerContract = z.array(entry.required({ website:true, company_email:true })).min(1).max(8);
export const keyRoleFormat = { type: "json_schema", name: "key_role_explore_contacts", strict: true,
  schema: z.toJSONSchema(providerContract, { target: "draft-7" }) };

export async function loadKeyRoleSkill(deadline: AbortSignal) {
  const [source, script, originals] = await Promise.all([readFile(template), readFile(validator),
    Promise.all(Object.entries(originResources).map(async ([path, expected]) => {
      // Git for Windows may materialize these pinned text resources with CRLF.
      // Keep validating the original canonical LF text, including every other byte.
      const raw = await readFile(new URL(path, root));
      const canonical = Buffer.from(raw.toString("utf8").replace(/\r\n/g, "\n"), "utf8");
      const actual = sha256(canonical);
      if (actual !== expected) throw Error("key-role-explore 附件资源与固定版本不一致");
      return [path, actual];
    }))]);
  await runValidator("", deadline, "--contacts-self-check");
  return { instructions: source.toString("utf8"), templateSha256: sha256(source), validatorSha256: sha256(script),
    upstreamSha256: sha256(JSON.stringify(originals)) };
}

async function runValidator(content: string, deadline: AbortSignal, mode = "--contacts-only") {
  await new Promise<void>((resolve, reject) => {
    const processHandle = spawn(process.env.PYTHON || "python", [fileURLToPath(validator), mode, "-"], {
      windowsHide: true, stdio: ["pipe", "ignore", "ignore"],
      signal: AbortSignal.any([deadline, AbortSignal.timeout(5000)]),
    });
    const failed = () => reject(Error("key-role-explore 工作台校验器未通过"));
    processHandle.once("error", failed);
    processHandle.once("close", code => code === 0 ? resolve() : failed());
    processHandle.stdin.on("error", failed);
    processHandle.stdin.end(content, "utf8");
  });
}

// A company mailbox can be admitted from an independently witnessed official legal page
// even when the model fails to return its own structured receipt.
export async function readDeclaredCompanyMailbox(id: string, d: Dossier, pages: PublicPage[], deadline: AbortSignal) {
  const official = hostname(d.website);
  if (!official) return [];
  const owner = d.name.replace(/[.*+?^${}()|[\]\\]/gu,"\\$&");
  const legalOwner = new RegExp(
    "(?:provider and therefore responsible for (?:the|this) .{0,75}website is|responsible for (?:the|this) .{0,40}website is|anbieter und somit verantwortlich .{0,80}(?:ist|ist die)|[eé]diteur du site(?: internet)?(?: est)?|site (?:est )?[eé]dit[eé] par)" +
    "\\s*(?:die\\s+|the\\s+|la\\s+)?" + owner + "(?![\\p{L}\\p{N}])", "iu");
  for (const [index,page] of pages.entries()) {
    if (!sameBusinessHost(hostname(page.url),official)) continue;
    const match = legalOwner.exec(page.text);
    if (!match) continue;
    const links = [...new Set(page.links.flatMap(link=>{
      if (!/^mailto:/iu.test(link)) return [];
      const address = link.slice(7).split("?")[0];
      return /^(?:info|office|contact|kontakt|contato|contacto|enquiries)@[a-z0-9.-]+\.[a-z]{2,}$/iu.test(address) &&
        sameBusinessHost(official,hostname("https://" + address.split("@")[1])) ? [address] : [];
    }))];
    for (const address of links) {
      const start = Math.max(0,match.index - 420);
      const end = Math.min(page.text.length,match.index + match[0].length + 420);
      const visible = page.text.slice(start,end).indexOf(address);
      if (visible < 0) continue;
      const at = start + visible;
      const quote = page.text.slice(Math.min(at,match.index),Math.max(at + address.length,match.index + match[0].length));
      if (/whistle|group shared|parent company|招聘|总公司专用|仅供集团|privacy|data protection|recruit/iu.test(quote)) continue;
      const data = [{
        company_id:id,input_index:0,company_name:d.name,website:null,
        company_email:{value:address,source_id:index+1,quote,entity_quote:d.name},
        contacts:[],named_leads:[],gaps:[],sources:[page.url],
      }];
      const [report] = await validateKeyRoleReceipt(JSON.stringify(data),[{id,name:d.name,pages}],deadline);
      return report.findings;
    }
  }
  return [];
}

type Expected = { id: string; name: string; pages: PublicPage[] };

function sourceKey(raw: string) {
  if (!URL.canParse(raw)) return raw;
  const url = new URL(raw);
  if (!/\.pdf$/iu.test(url.pathname) && !/^#(?:page=)?\d/iu.test(url.hash)) url.hash = "";
  return url.href;
}

export async function validateKeyRoleReceipt(content: string, expected: Expected[], deadline: AbortSignal) {
  let raw: unknown;
  const trimmed = content.trim();
  const fenced = /^```(?:json)?[ \t]*\r?\n([\s\S]*?)\r?\n```$/iu.exec(trimmed);
  const payload = fenced?.[1] ?? trimmed;
  try { raw = JSON.parse(payload); }
  catch { throw new KeyRoleReceiptError("response-json","模型没有返回合法 JSON"); }
  const result = contract.safeParse(raw);
  if (!result.success) {
    const path = result.error.issues[0]?.path.map(value=>typeof value === "number" ? "#" :
      typeof value === "string" && /^(?:company_id|input_index|company_name|website|company_email|contacts|named_leads|gaps|sources|source_id|source_url|quote|entity_quote|value|name|title_raw|rank|phone|email|contact_method_kind|routing_instruction)$/u.test(value) ? value : "?").join(".");
    throw new KeyRoleReceiptError("response-schema","回执结构不符" + (path ? "（" + path + "）" : ""));
  }
  const entries = result.data;
  if (entries.length !== expected.length || new Set(entries.map(e => e.input_index)).size !== expected.length)
    throw new KeyRoleReceiptError("company-binding","联系人回执没有与输入逐项对应");
  const reports = entries.map(entry => {
    const company = expected[entry.input_index];
    if (!company || company.id !== entry.company_id || company.name !== entry.company_name)
      throw new KeyRoleReceiptError("company-binding","回执的企业编号、序号或主体名称不符");
    const known = new Set(company.pages.map(page=>sourceKey(page.url)));
    const used = new Set(entry.sources.map(sourceKey).filter(url=>known.has(url)));
    const findings: Finding[] = [];
    const submittedContacts = new Set<typeof entry.contacts[number] | typeof entry.named_leads[number]>();
    let dropped = entry.sources.length - used.size;
    const take = (field: Finding["field"], cite: z.infer<typeof citation>, value: string, name = "", role = "") => {
      const url = company.pages[cite.source_id - 1]?.url;
      if (!url || !used.has(sourceKey(url))) { dropped++; return false; }
      findings.push({ field, page: cite.source_id, quote: cite.quote, entityQuote: cite.entity_quote, value, name, role });
      return true;
    };
    if (entry.website && !take("website", entry.website, entry.website.value)) entry.website = null;
    if (entry.company_email && !take("officeEmail", entry.company_email, entry.company_email.value)) entry.company_email = null;
    const rows: (z.infer<typeof contact> | z.infer<typeof identity>)[] = [...entry.contacts, ...entry.named_leads].sort((a,b) => a.rank - b.rank);
    for (const person of rows) {
      const page = company.pages[person.source_id - 1];
      if (!page || sourceKey(person.source_url) !== sourceKey(page.url) || !used.has(sourceKey(page.url))) { dropped++; continue; }
      take("person", person, person.name, person.name, person.title_raw);
      person.source_url = page.url;
      submittedContacts.add(person);
      if (!("contact_method_kind" in person)) continue;
      const direct = person.contact_method_kind === "direct";
      const context = [person.contact_method_kind, person.routing_instruction].filter(Boolean).join(" · ");
      if (person.phone && !take(direct ? "personPhone" : "officePhone", person.phone, person.phone.value,
        direct ? person.name : "", direct ? person.title_raw : context)) person.phone = null;
      if (person.email && !take(direct ? "personEmail" : "officeEmail", person.email, person.email.value,
        direct ? person.name : "", direct ? person.title_raw : context)) person.email = null;
    }
    if (dropped && !findings.length)
      throw new KeyRoleReceiptError("source-binding","回执字段没有与该企业已读来源对应");
    entry.contacts = entry.contacts.filter(person=>submittedContacts.has(person));
    entry.named_leads = entry.named_leads.filter(person=>submittedContacts.has(person));
    for (const person of entry.contacts.filter(person=>!person.phone && !person.email)) {
      const {rank,name,title_raw,source_url,source_id,quote,entity_quote} = person;
      entry.named_leads.push({rank,name,title_raw,source_url,source_id,quote,entity_quote});
    }
    entry.contacts = entry.contacts.filter(person=>person.phone || person.email);
    entry.sources = [...new Set(company.pages.filter(page=>used.has(sourceKey(page.url))).map(page=>page.url))];
    return { id: company.id, findings, gapCount: entry.gaps.length, dropped };
  });
  await runValidator(JSON.stringify(entries), deadline).catch(() => {
    throw new KeyRoleReceiptError("python-validator","Python 校验拒绝或未正常结束");
  });
  return reports;
}
