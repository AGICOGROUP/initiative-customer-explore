import { createHash } from "node:crypto";
import { readFile, access } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
import type { Dossier } from "./domain";
import { hostname, normalized, registration } from "./company-identity";
import { readPublic, readPublicGovernancePdf, type PublicPage } from "./evidence";
import { displayedKeyContacts } from "./dossier-presentation";

import { keyRoleFormat, loadKeyRoleSkill, validateKeyRoleReceipt, KeyRoleReceiptError, readDeclaredCompanyMailbox } from "./key-role-follow-up";
import { protectResearchText } from "./research-privacy";
import { appointmentPages, governanceReportLinks } from "./governance-evidence";
import { operatorNoticeLinks } from "./site-operator-evidence";
import { arrayFormat, parseCompanyArray, type Finding, type FollowUpGrade } from "./company-follow-up-protocol";
export type { Finding } from "./company-follow-up-protocol";
const prompt = new URL("./company-follow-up-prompt.md", import.meta.url);

const origin = "https://api.deepseek.com";
export const model = "deepseek-flash";
const keyFile = process.env.AGICO_DEEPSEEK_KEY_FILE ||
  (process.env.LOCALAPPDATA ? join(process.env.LOCALAPPDATA, "AGICO", "Workbench-secrets", "deepseek.key") : "");

export class FollowUpError extends Error {}

export function followUpReadKey(url: string) {
  const reference = new URL(url);
  if (!/^#page=\d+$/iu.test(reference.hash)) reference.hash = "";
  return reference.href;
}

export function contactSourceExcerpt(text: string, company = "") {
  if (text.length <= 6500) return text;
  const candidates = [...text.matchAll(/[\p{L}\d._%+-]+@[\p{L}\d.-]+\.[a-z]{2,}|(?:\+\d{1,3}[ .()-]*)\d[\d .()-]{6,}\d|\b(?:co[- ]?g[ée]rant(?:e|s|es)?|g[ée]rant(?:e|s|es)?|board members?|managing members?|legal representative|administrateur(?:s)?|directeur(?:s)?|plant manager)\b/giu)];
  const windows = new Map<number, {text:string;score:number}>();
  const fold = (value:string) => value.normalize("NFKD").replace(/\p{M}/gu,"").toLowerCase().replace(/[^\p{L}\p{N}]+/gu," ").trim();
  const companyName=fold(company);
  for (const match of candidates) {
    if (match.index < 2250) continue;
    const offset = Math.floor(match.index / 400) * 400;
    const fragment=text.slice(Math.max(0, offset - 420), offset + 560);
    const local=text.slice(Math.max(0,match.index-250),match.index);
    const label=match[0].split("@")[0].split(/[._-]/u).filter(word=>word.length>=2);
    const named = label.length >= 2 && label.every(word=>fold(local).includes(fold(word)));
    const responsible = /g[ée]rant|board member|legal representative|manager|direct(?:or|eur|rice)|leitung|vertrieb|responsable|chef|采购|负责人/iu.test(local);
    const owns = companyName.length >= 5 && fold(fragment).includes(companyName);
    const score = Number(named)*4 + Number(responsible)*2 + Number(owns)*4 + Number(match[0].includes("@"));
    if (score > (windows.get(offset)?.score ?? -1)) windows.set(offset,{text:fragment,score});
  }
  if (!windows.size) return text.slice(0,6500);
  const best=[...windows.entries()].sort((a,b)=>b[1].score-a[1].score).slice(0,4).sort((a,b)=>a[0]-b[0]);
  return [text.slice(0,2250),...best.map(([,fragment])=>fragment.text)].join("\n[… 原文段落分隔 …]\n");
}

export async function deepSeekAvailable() {
  return Boolean(keyFile && await access(keyFile).then(() => true, () => false));
}

async function request(path: "/v1/tools/search" | "/v1/responses", key: string, body: object, deadline: AbortSignal) {
  try {
    const reply = await fetch(origin + path, {
      method: "POST", redirect: "error", headers: { Authorization: "Bearer " + key, "Content-Type": "application/json" },
      body: JSON.stringify(body), signal: AbortSignal.any([deadline, AbortSignal.timeout(38_000)]),
    });
    if (!reply.ok) {
      const issues: Record<number, string> = {
        401: "凭据无效", 402: "账户余额不足", 403: "接口未授权或访问被拒绝", 429: "服务限流，请稍后重试",
      };
      throw new FollowUpError("DeepSeek " + (issues[reply.status] ?? "接口调用失败") + "（HTTP " + reply.status + "）");
    }
    return await reply.json();
  } catch (error) {
    if (error instanceof FollowUpError) throw error;
    throw new FollowUpError("DeepSeek 接口连接失败、超时或返回不可用");
  }
}

export type FollowUpReceipt = {
  findings: Finding[]; pages: PublicPage[]; attempted: number;
  officeEmailReport?: {value:string;sourceUrl:string;quote:string;corroborationUrl:string;corroborationQuote:string};
  rating?: FollowUpGrade | null;
  warnings?: string[]; contactResearchComplete?: boolean;
  transport?: { protocol: "company-array-v1"; companyResults: number; topLevel: "array"; responseSha256: string; templateSha256: string;
    sourceFailures?: { url: string; reason: string }[];
    skill?: "key-role-explore"; searchRounds?: ("answered" | "failed")[]; validator?: "passed"; validatorSha256?: string; upstreamSha256?: string; gapCount?: number; executor?: "codex"; rawProposals?: number; sourceReads?: number; sourceReadFailures?: number; rejectedBeforeVerification?: number; linkedinSearches?: number; linkedinUrls?: string[]; linkedinQueries?: string[]; linkedinStatus?: string; modelCalls?: number; model?:string; receiptWrittenFrom?: "official-source" | "model" };
};
const searches = z.object({ results: z.array(z.object({ url: z.string() })) });
const reply = z.object({
  model: z.string().regex(/^[a-z0-9._-]{1,80}$/iu).optional(),
  status: z.string(),
  incomplete_details: z.object({reason:z.string()}).nullish(),
  output: z.array(z.object({
    type: z.string(),
    content: z.array(z.object({ type: z.string(), text: z.string().optional() })).optional(),
  })),
});
function webUrl(raw: string) {
  const url = URL.canParse(raw) ? new URL(raw) : undefined;
  if (url && /\.pdf$/iu.test(url.pathname) && url.hash && !/^#page=\d+$/iu.test(url.hash)) url.hash = "";
  return url && ["http:", "https:"].includes(url.protocol) && !url.username && !url.password &&
    protectResearchText(raw) === raw ? url.href : "";
}

export type ContactSearchRound = {
  id: string; query: string; fields: string[]; priorUrls: string[];
  priorReadUrls?: string[]; reusedContactUrls?: string[];
  priorOpenedUrls?: string[];
  evidence?: PublicPage[];
  observe: (data: { attempted?: string[]; read?: string[]; opened?: string[]; queries?: string[]; searches: number; models: number }, pages?: PublicPage[]) => Promise<void>;
  observeResponse?: (trace: {status:string; reason:string; parts:number; length:number; shape:string; sha256?:string; model?:string}) => Promise<void>;
};

export function contactProofCarryover(website:string, round?: ContactSearchRound) {
  const host=hostname(website);
  if (!host || !round?.id.startsWith("keyContact:")) return [];
  const reused=new Set((round.reusedContactUrls ?? []).map(followUpReadKey));
  return [...new Set((round.priorReadUrls ?? []).map(webUrl).filter(url=>url && hostname(url)===host)
    .map(followUpReadKey))].filter(url=>!reused.has(url) &&
      /contact|sales|gouvernance|about|a-propos|team|management|leadership|\.pdf/iu.test(new URL(url).pathname)).slice(0,3);
}

export function contactNavigationLinks(company: string, website: string, pages: PublicPage[], people: boolean) {
  const hosts = new Set([hostname(website)].filter(Boolean));
  const identity = normalized(company);
  for (const page of pages) {
    const host = hostname(page.url);
    if (!host) continue;
    const declared = page.organizations?.some(org => normalized(org.name) === identity && hostname(org.url) === host);
    const ownDocument = identity.length >= 6 &&
      /conditions|terms|about-this-site|impressum|mentions[-_]legales|legal|privacy/iu.test(new URL(page.url).pathname) &&
      normalized(page.text).includes(identity) &&
      normalized(host.split(".")[0]).length >= 5 && identity.startsWith(normalized(host.split(".")[0]));
    if (declared || ownDocument) hosts.add(host);
  }
  const relevant = /contact|contato|contacto|imprint|legal[-_/]|mentions[-_]légales|equipe|team|management|leitung|direction|leadership|a-propos|gouvernance|news|communique|董事|联系/iu;
  const persona = /(?:sales|service|contact)[-_/](?:persons?|contacts?|team)|ansprechpartner|gouvernance|a-propos|leadership|management|equipe|team|direction/iu;
  const links = pages.filter(page => hosts.has(hostname(page.url))).flatMap(page => page.links.flatMap(link => {
    if (!URL.canParse(link, page.url)) return [];
    const destination = new URL(link, page.url);
    return hosts.has(hostname(destination.href)) && relevant.test(destination.pathname) ? [webUrl(destination.href)] : [];
  }));
  return [...new Set(links.filter(Boolean))].sort((a,b) => people
    ? Number(persona.test(new URL(b).pathname)) - Number(persona.test(new URL(a).pathname)) : 0);
}

export async function researchCompany(companyId: string, d: Dossier, missing: string[], deadline: AbortSignal, contactsOnly = false, round?: ContactSearchRound): Promise<FollowUpReceipt> {
  const skill = contactsOnly ? await loadKeyRoleSkill(deadline).catch(() => {
    throw new FollowUpError("key-role-explore 资源版本或校验器不可用，未启动检索");
  }) : undefined;
  const key = (keyFile ? await readFile(keyFile, "utf8").catch(() => "") : "").trim();
  if (!/^sk-[a-z0-9_-]{20,}$/iu.test(key)) throw new FollowUpError("DeepSeek 服务端凭据未配置或格式无效");
  const company = d.name.replace(/"/gu, "").slice(0, 65);
  const location = (d.city || d.country).replace(/"/gu, "").slice(0, 23);
  const scope = '"' + company + '" ' + location;
  const search = async (suffix: string) => searches.parse(await request("/v1/tools/search", key, {
    query: protectResearchText((/rapport annuel|annual report|registre légal|company register/iu.test(suffix) ?
      '"' + company + '" ' + d.country : scope) + " " + suffix).slice(0, 128), count: 5, need_content: false,
  }, deadline)).results.map(result => result.url);
  const pages: PublicPage[] = [];
  const tried = new Set<string>();
  const previous = new Set(round?.priorUrls.map(followUpReadKey) ?? []);
  const unvisited = (url: string) => !previous.has(followUpReadKey(url));
  const governance = contactsOnly && /rapport annuel|annual report|registre légal|company register/iu.test(round?.query ?? "");
  let modelCalls = 0;
  const observe = () => round?.observe({ attempted:[...tried], read:pages.map(page=>page.url),
    searches:searchRounds.length, models:modelCalls },pages);
  async function readUrls(raw: string[], limit = 8, carryover = false) {
    const urls = [...new Set(raw.map(webUrl).filter(url => url && !tried.has(url) && (carryover || unvisited(url))))].slice(0, limit);
    urls.forEach(url => tried.add(url));
    await observe();
    const entries = await Promise.allSettled(urls.map(url => governance && /\.pdf$/iu.test(new URL(url).pathname) ?
      readPublicGovernancePdf(url,deadline) : readPublic(url, deadline)));
    for (const entry of entries) {
      if (entry.status !== "fulfilled") continue;
      const focused = contactsOnly ? appointmentPages(entry.value,d.name) : [];
      for (const page of [...focused,entry.value]) {
        if (!pages.some(current=>current.url===page.url) && pages.length < 12) pages.push(page);
      }
    }
    await observe();
  }
  const searchRounds: ("answered" | "failed")[] = [];
  const currentPeople = contactsOnly ? displayedKeyContacts(d) : [];
  if (contactsOnly) {
    searchRounds.push("failed");
    await observe();
    const priorProof=contactProofCarryover(d.website,round);
    const cached=new Map(round?.evidence?.map(page=>[followUpReadKey(page.url),page]));
    for(const url of priorProof) {
      const page=cached.get(url);
      if(page){pages.push(page);tried.add(url);}
    }
    await readUrls(priorProof.filter(url=>!cached.has(url)),3,true);
    let found:string[]=[];
    try {
      found=await search(round?.query || "official website corporate email management contact");
      searchRounds[0]="answered";
    } catch (error) {
      if(!pages.length || /HTTP (?:400|401|402|403|429)|拒绝/u.test(error instanceof Error ? error.message : "")) throw error;
    }
    const seeds = [d.website, ...(round?.fields.includes("keyContact") ? currentPeople.map(person => person.sourceUrl) : [])];
    await readUrls([...seeds, ...found], 6-priorProof.length);
  } else {
    const results = await Promise.allSettled(["official contact", "management director procurement"].map(search));
    await readUrls([d.website, ...results.flatMap(result => result.status === "fulfilled" ? result.value : [])]);
    if (!tried.size && results.every(result => result.status === "rejected")) {
      const failure = results[0] as PromiseRejectedResult;
      throw failure.reason instanceof FollowUpError ? failure.reason : new FollowUpError("DeepSeek 搜索回执不可用");
    }
  }
  const evidence = [...pages,...(round?.evidence ?? [])];
  const notices = contactsOnly && !d.website ? operatorNoticeLinks(evidence) : [];
  const links = contactNavigationLinks(d.name,d.website,evidence,
    Boolean(round?.fields.includes("keyContact")));
  const reports = governance ? governanceReportLinks(evidence).slice(0,2) : [];
  const additional = [...new Set([...reports,...notices,...links])].filter(url =>
    unvisited(url) && !tried.has(url) && !pages.some(p => p.url === url)).slice(0,3);
  await readUrls(additional, Math.max(0, 12 - pages.length));
  await observe();
  if (!pages.length && contactsOnly) return { findings:[], pages:[], attempted:tried.size, rating:null };
  if (!pages.length) throw new FollowUpError("公开来源未读到可核对正文");
  const input = [{
    company_id: companyId, company_name: d.name, country: d.country, locality: d.city, website: webUrl(d.website),
    registration: registration(d), missing, ...(skill ? { input_index: 0,
      existing_named_leads: (round?.fields.includes("keyContact") ? currentPeople : []).map(person => ({ name: person.name, title: person.role, source_url: person.sourceUrl })),
      missing_fields: round?.fields ?? ["website","officeEmail","keyContact"], route:round?.id,
      search_rounds: searchRounds.length } : {}),
    sources: pages.map((page, i) => ({ source_id: i + 1, url: page.url, title: page.title,
      contact: page.contactText?.slice(0, 3500), records: page.contactRecords?.slice(0, 15),
      text: contactsOnly ? contactSourceExcerpt(page.text,d.name) : page.text.slice(0, 6500) })),
  }];
  const promptBytes = skill ? undefined : await readFile(prompt);
  const instructions = skill?.instructions ?? promptBytes!.toString("utf8").trim();
  const templateSha256 = skill?.templateSha256 ?? createHash("sha256").update(promptBytes!).digest("hex");
  const extracted = skill && round?.fields.includes("officeEmail")
    ? await readDeclaredCompanyMailbox(companyId,d,pages,deadline).catch(() => []) : [];
  function publicReceipt(warnings: string[] = []): FollowUpReceipt {
    const proof = JSON.stringify(extracted);
    return {findings:extracted,pages,attempted:tried.size,rating:null,warnings,
      transport:{protocol:"company-array-v1",topLevel:"array",companyResults:1,
        responseSha256:createHash("sha256").update(proof).digest("hex"),templateSha256,skill:"key-role-explore",
        searchRounds,validator:"passed",validatorSha256:skill!.validatorSha256,
        upstreamSha256:skill!.upstreamSha256,modelCalls,receiptWrittenFrom:"official-source"}};
  }
  if (extracted.length && round?.fields.length === 1) return publicReceipt();
  try {
    for (let attempt = 0; attempt < (skill ? 1 : 2); attempt++) {
      modelCalls++;
      await observe();
      const response = reply.safeParse(await request("/v1/responses", key, {
        model, reasoning: { effort: "none" }, max_output_tokens: 3600, store: false, text: { format: skill ? keyRoleFormat : arrayFormat },
        input: [{ role: "system", content: instructions }, { role: "user", content: protectResearchText(JSON.stringify(input)) }],
      }, deadline));
      const responseParts=response.success ? response.data.output.filter(item=>item.type==="message").flatMap(item=>item.content??[]) : [];
      const rawShape=responseParts.map(part=>part.text ?? "").join("").trim();
      await round?.observeResponse?.({status:response.success ? (["completed","incomplete","failed"].includes(response.data.status) ? response.data.status : "other") : "invalid-envelope",
        model:response.success ? response.data.model : undefined,
        reason:response.success && ["max_output_tokens","content_filter"].includes(response.data.incomplete_details?.reason ?? "") ?
          response.data.incomplete_details!.reason : "",parts:responseParts.length,length:rawShape.length,
        shape:rawShape.startsWith("[") ? "array-prefix" : rawShape.startsWith("{") ? "object-prefix" : rawShape.startsWith("```") ? "code-fence" : rawShape ? "other-text" : "empty",
        sha256:rawShape ? createHash("sha256").update(rawShape).digest("hex") : undefined});
      if (!response.success) {
        if (skill) throw new FollowUpError(new KeyRoleReceiptError("provider-envelope","DeepSeek Responses 返回包结构异常").message);
        continue;
      }
      if (response.data.incomplete_details?.reason === "content_filter" ||
          response.data.output.some(item => item.content?.some(part => part.type === "refusal")))
        throw new FollowUpError("DeepSeek 拒绝返回本次背调资料，原档案已保留");
      if (response.data.status !== "completed") {
        if (skill) {
          const detail = response.data.incomplete_details?.reason === "max_output_tokens"
            ? "模型输出在令牌上限处结束" : "模型未形成完整回执";
          throw new FollowUpError(new KeyRoleReceiptError("provider-status",detail).message);
        }
        continue;
      }
      const parts = response.data.output.filter(item => item.type === "message").flatMap(item => item.content ?? []);
      if (!parts.length || parts.some(part => part.type !== "output_text" || typeof part.text !== "string")) {
        if (skill) throw new FollowUpError(new KeyRoleReceiptError("provider-content","DeepSeek 未返回可解析的文本回执").message);
        continue;
      }
      try {
        const raw = parts.map(part => part.text).join("");
        const responseSha256 = createHash("sha256").update(raw).digest("hex");
        if (skill) {
          const entries = await validateKeyRoleReceipt(raw, [{ id: companyId, name: d.name, pages }], deadline);
          return { findings: [...extracted,...entries[0].findings], pages, attempted: tried.size, rating: null,
            warnings: entries[0].dropped ? ["部分字段的来源与已读原文不一致"] : undefined,
            transport: { protocol: "company-array-v1", topLevel: "array", companyResults: entries.length, responseSha256,
              templateSha256, skill: "key-role-explore", searchRounds, validator: "passed", validatorSha256: skill.validatorSha256,
              upstreamSha256: skill.upstreamSha256, modelCalls: attempt + 1, model:response.data.model, receiptWrittenFrom:"model", gapCount: entries[0].gapCount } };
        }
        const entries = parseCompanyArray(raw, new Map([[companyId, pages.length]]));
        const report = entries[0];
        return { findings: report?.findings ?? [], rating: report?.rating ?? null, pages,
          attempted: tried.size,
          transport: { protocol: "company-array-v1", companyResults: entries.length, topLevel: "array", responseSha256, templateSha256 } };
      } catch (error) {
        if (skill && error instanceof KeyRoleReceiptError) throw new FollowUpError(error.message);
        if (skill) throw new FollowUpError("key-role-explore 回执核对未完成");
        /* The legacy full-profile operation keeps its existing format retry. */
      }
    }
    throw new FollowUpError(skill ? "DeepSeek 联系人回执格式、来源或 Skill 校验未通过，原档案已保留" :
      "DeepSeek 未交回与企业编号一致的 JSON 数组");
  } catch (error) {
    if (extracted.length && error instanceof FollowUpError && !deadline.aborted) return publicReceipt([error.message]);
    throw error;
  }
}
