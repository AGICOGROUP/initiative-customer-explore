import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtemp, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { z } from "zod";
import type { Dossier } from "./domain";
import { registration, hostname } from "./company-identity";
import { readPublic, readPublicGovernancePdf, type PublicPage } from "./evidence";
import { displayedKeyContacts } from "./dossier-presentation";
import { protectResearchText } from "./research-privacy";
import { FollowUpError, type FollowUpReceipt, type ContactSearchRound } from "./deepseek-follow-up";
import { appointmentPages, governanceReportLinks } from "./governance-evidence";
import type { Finding } from "./company-follow-up-protocol";

const template = new URL("../.agents/skills/key-role-explore/references/workbench-codex-prompt.md", import.meta.url);
export const contactCodexModel = "gpt-6.2-sol";
export const contactCodexBudgetMs = 240_000;
const sha = (text: string) => createHash("sha256").update(text).digest("hex");
export class ContactExecutorUnavailable extends FollowUpError {}
const source = z.object({ url:z.url(), quote:z.string().trim().min(8).max(2000),published_at:z.string().nullable() });
const channel = z.string().trim().min(1).max(360).nullable();
const receiptSchema = z.array(z.object({
  company_id:z.string(),company_name:z.string(),website:channel,company_email:channel,switchboard:channel,address:channel,
  field_evidence:z.object({website:z.array(source),company_email:z.array(source),switchboard:z.array(source),address:z.array(source)}),
  contacts:z.array(z.object({name:z.string().trim().min(2).max(160),title:z.string().trim().min(2).max(180),
    role_status:z.enum(["current","needs_review","historical"]),direct_email:channel,direct_phone:channel,
    routing:z.object({email:channel,phone:channel,url:channel,owner:z.string(),instruction:z.string()}).nullable(),
    role_evidence:z.array(source),channel_evidence:z.array(source)})).max(2),
  visited_urls:z.array(z.url()),gaps:z.array(z.string()),
})).length(1);
type Citation = z.infer<typeof source>;
type SourceRejection = "unsafe-value" | "original-unread" | "quote-mismatch" | "entity-or-channel-mismatch" | "role-not-current";
export type CodexContactReceipt = FollowUpReceipt & {
  sourceRejections?: Partial<Record<Finding["field"], Partial<Record<SourceRejection, number>>>>;
};
const key = (value:string) => value.normalize("NFKD").replace(/\p{M}/gu,"").toLowerCase()
  .replace(/[^\p{L}\p{N}]+/gu," ").trim();
const contains = (value:string, needle:string) => Boolean(key(needle)) && (" "+key(value)+" ").includes(" "+key(needle)+" ");
function urlKey(value:string) {
  if (!URL.canParse(value) || protectResearchText(value) !== value) return "";
  const url=new URL(value);
  if (!["http:","https:"].includes(url.protocol) || url.username || url.password) return "";
  if (!/^#page=\d+$/u.test(url.hash)) url.hash="";
  return url.href;
}

export function parseCodexContactReceipt(raw:string, id:string, name:string) {
  let body:unknown;
  try { body=JSON.parse(raw); }
  catch { throw new FollowUpError("联系人回执无法直接解析为 JSON 数组"); }
  const parsed=receiptSchema.safeParse(body);
  if (!parsed.success) throw new FollowUpError("联系人回执数组结构不符");
  const [result]=parsed.data;
  if (result.company_id!==id) throw new FollowUpError("联系人回执主体编号不符");
  if (key(result.company_name)!==key(name)) throw new FollowUpError("联系人回执主体名称不符");
  return result;
}

export function reportedOfficeEmail(result:ReturnType<typeof parseCodexContactReceipt>,d:Dossier,attempted:string[],
  failures:{url:string;reason:string}[]): FollowUpReceipt["officeEmailReport"] {
  const value = result.company_email?.toLowerCase() ?? "";
  if (!/^(?:info|office|contact(?:us)?|contato|sales|commercial|service)(?:[._+-][\w-]+)?@[a-z0-9.-]+\.[a-z]{2,}$/u.test(value)) return;
  const domain = value.split("@")[1];
  const inputName = key(d.name).replace(/(?:\s+(?:s a|s a r l|sa|sarl|ltd|limited|inc|llc|gmbh|plc))+$/u,"");
  if (!inputName) return;
  const citations = result.field_evidence.company_email.filter(cite => {
    const url = urlKey(cite.url);
    return url && attempted.includes(url) && cite.quote.toLowerCase().includes(value) &&
      protectResearchText(cite.quote)===cite.quote && !/recrut|career|privacy|whistle|招聘|举报/iu.test(cite.quote);
  });
  const first = citations.find(cite=>hostname(cite.url)===domain &&
    failures.some(item=>item.url===urlKey(cite.url) && /^(?:EPROTO|ENOTFOUND|ETIMEDOUT|ECONNRESET|TimeoutError)$/u.test(item.reason)));
  const second = citations.find(cite=>hostname(cite.url)!==domain && !hostname(cite.url).endsWith("."+domain) &&
    contains(cite.quote,inputName) && (key(d.city).length < 4 || contains(cite.quote,d.city)));
  if (first && second) return {value,sourceUrl:urlKey(first.url),quote:first.quote,
    corroborationUrl:urlKey(second.url),corroborationQuote:second.quote};
}
export function codexContactFindings(result:ReturnType<typeof parseCodexContactReceipt>, d:Dossier, pages:PublicPage[],
  rejections: NonNullable<CodexContactReceipt["sourceRejections"]> = {}) {
  const found:Finding[]=[];
  const sites=d.discoveryResult?.facilities?.map(s=>s.site)??[];
  const identityHints=[d.city,...sites].filter(text=>key(text).length>=4);
  const reg=registration(d).split(":").at(-1)??"";
  const known=hostname(d.website);
  const officialBrand=key(d.name).replace(/(?:\s+(?:s a|s a r l|sa|sarl|ltd|limited|inc|llc|gmbh|plc))+$/u,"");
  const normalizedHost=(value:string)=>hostname(value).replace(/^www\./u,"");
  function reject(field:Finding["field"], reason:SourceRejection) {
    const counts = rejections[field] ??= {};
    counts[reason] = (counts[reason] ?? 0) + 1;
  }
  function add(field:Finding["field"],value:string|null,citations:Citation[],name="",role="",roleStatus?:"current"|"needs_review"|"historical",routing?:Finding["routing"]) {
    if (!value) return;
    if (protectResearchText(value)!==value || /[＊*•]|xxx/iu.test(value)) return reject(field,"unsafe-value");
    let hasOriginal=false, hasQuote=false;
    for (const cite of citations) {
      const i=pages.findIndex(page=>urlKey(page.url)===urlKey(cite.url));
      if (i<0 || !urlKey(cite.url) || protectResearchText(cite.quote)!==cite.quote) continue;
      hasOriginal=true;
      const page=pages[i];
      const quote=key(cite.quote);
      const originals=[page.text,...(page.contactRecords??[])];
      if (!quote || !originals.some(text=>key(text).includes(quote))) continue;
      hasQuote=true;
      const sameSite=known && normalizedHost(d.website)===normalizedHost(page.url);
      const localEntity=contains(cite.quote,d.name);
      const nearby=originals.some(text=> {
        const at=key(text).indexOf(quote);
        return at>=0 && contains(key(text).slice(Math.max(0,at-280),at+quote.length+280),d.name);
      });
      const scoped=localEntity && (identityHints.some(hint=>contains(cite.quote,hint)) ||
        reg.length>=7 && key(cite.quote).replaceAll(" ","").includes(key(reg).replaceAll(" ","")));
      const publisher=[page.title,page.footerText??"",...(page.organizations??[]).map(org=>org.name)]
        .some(text=>contains(text,d.name) || sameSite && officialBrand.length>=5 && contains(text,officialBrand));
      if (!(sameSite && (localEntity || nearby || publisher) || scoped)) continue;
      if (field.startsWith("person") && (!contains(cite.quote,name) || !contains(cite.quote,role))) continue;
      if (routing && (!localEntity || !contains(cite.quote,routing.owner) ||
          !contains(cite.quote,value) && !cite.quote.includes(value) ||
          protectResearchText(routing.instruction)!==routing.instruction)) continue;
      if (field==="website" && (!publisher && !sameSite || normalizedHost(value)!==normalizedHost(page.url))) continue;
      const selfReported = /(?:^|\.)(?:linkedin\.com|viadeo\.journaldunet\.com)$/iu.test(hostname(page.url)) &&
        /\/(?:in|p)\//iu.test(new URL(page.url).pathname);
      if (selfReported && field.startsWith("person") && field!=="person") continue;
      const verifiedStatus = selfReported && roleStatus==="current" ? "needs_review" : roleStatus;
      found.push({field,value,page:i+1,quote:cite.quote,entityQuote:d.name,name,role,roleStatus:verifiedStatus,routing,
        publishedAt:cite.published_at??undefined});
      return;
    }
    reject(field, hasQuote ? "entity-or-channel-mismatch" : hasOriginal ? "quote-mismatch" : "original-unread");
  }
  add("website",result.website,result.field_evidence.website);
  add("officeEmail",result.company_email,result.field_evidence.company_email);
  add("officePhone",result.switchboard,result.field_evidence.switchboard);
  for (const person of result.contacts) {
    add("person",person.name,person.role_evidence,person.name,person.title,person.role_status);
    if (person.routing?.owner && person.routing.instruction) {
      const routing={owner:person.routing.owner,instruction:person.routing.instruction};
      add("officeEmail",person.routing.email,person.channel_evidence,"","",undefined,routing);
      add("officePhone",person.routing.phone,person.channel_evidence,"","",undefined,routing);
    }
    if (person.role_status!=="current") {
      if (person.direct_email) reject("personEmail","role-not-current");
      if (person.direct_phone) reject("personPhone","role-not-current");
      continue;
    }
    add("personEmail",person.direct_email,person.channel_evidence,person.name,person.title,"current");
    add("personPhone",person.direct_phone,person.channel_evidence,person.name,person.title,"current");
  }
  return found;
}
async function runCodex(prompt:string, company:string, signal:AbortSignal,
    observe?: (searches:number,opened:string[],queries:string[])=>Promise<void>) {
  signal.throwIfAborted();
  const dir=await mkdtemp(join(tmpdir(),"agico-contact-"));
  const exe=process.env.CODEX_EXECUTABLE || "codex";
  const args=["exec","--ignore-rules","--sandbox","read-only","-C",dir,"--ephemeral","--ignore-user-config","--skip-git-repo-check",
    "-c",'model_reasoning_effort="low"',"-c","features.shell_tool=false","-c","features.plugins=false","-c","features.multi_agent=false",
    "-c","features.apps=false","-c",'web_search="live"',"--json","-m",contactCodexModel,"-"];
  const env={...Object.fromEntries(Object.entries(process.env).filter(([name])=>!/TOKEN|API_KEY|SECRET|PASSWORD|^AGICO_|^DEEPSEEK_/iu.test(name))),NODE_ENV:process.env.NODE_ENV};
  const child=spawn(exe,args,{cwd:dir,env,windowsHide:true,stdio:["pipe","pipe","pipe"]});
  const linkedinQueries=new Set<string>();
  const openedUrls=new Set<string>();
  const searchedQueries=new Set<string>();
  let raw="",searches=0,problem="",stderr="",safetyRejected=false;
  let lastReported=0;
  let reporting: Promise<void> | undefined;
  let reportError: unknown;
  const report = () => {
    if (!observe || reporting || reportError || searches===lastReported) return;
    lastReported=searches;
    reporting=observe(searches,[...openedUrls].slice(-24),[...searchedQueries].slice(-64)).catch(error=>{reportError=error;})
      .finally(()=>{reporting=undefined;});
  };
  const abort=()=>{
    child.kill();
  };
  signal.addEventListener("abort",abort,{once:true});
  try {
    if (signal.aborted) abort();
    child.stderr.on("data",bytes=>{stderr=(stderr+String(bytes)).slice(-8000);});
    child.stdin.on("error",()=>{});
    const lines=createInterface({input:child.stdout});
    lines.on("line",line=>{
      let event;try{event=JSON.parse(line);}catch{return;}
      if (event.type==="item.completed" && event.item?.type==="agent_message") raw=event.item.text??"";
      if (event.type==="item.completed" && event.item?.type==="web_search") {
        searches++;
        const action = event.item.action;
        if (["open_page", "open", "find_in_page", "find", "click", "click_link"].includes(action?.type)) {
          for (const target of [action.url,action.result_url,event.item.url,
            ...(Array.isArray(action.urls) ? action.urls : [])]) {
            const url = typeof target === "string" ? urlKey(target) : "";
            if (url) openedUrls.add(url);
          }
        }
        const queries:unknown[]=[event.item.query,event.item.action?.query,
          ...(Array.isArray(event.item.action?.queries)?event.item.action.queries:[])];
        const companyKey=key(company).replace(/\s+(?:s a|sarl|ltd|llc|plc|inc|gmbh)$/u,"");
        for (const query of queries) {
          if (typeof query!=="string" || !query.trim()) continue;
          searchedQueries.add(protectResearchText(query).slice(0,350));
          if (/(?:site:)?(?:www\.)?linkedin\.com/iu.test(query) &&
              companyKey && contains(query,companyKey) && protectResearchText(query)===query)
            linkedinQueries.add(query.slice(0,350));
        }
        if (searches===1 || searches-lastReported>=4) report();
      }
      if (event.type==="error" || event.type==="turn.failed") {
        problem=String(event.message??event.error?.message??"").slice(0,800);
        safetyRejected ||= /invalid prompt|content.filter|policy|safety|拒绝/iu.test(problem);
      }
    });
    child.stdin.end(prompt,"utf8");
    const exit=await new Promise<number|null>((resolve,reject)=>{
      child.once("error",error=>reject(new ContactExecutorUnavailable("本机联系人执行器无法启动",{cause:error})));
      child.once("close",code=>resolve(code));
    });
    if(safetyRejected || /invalid prompt|content.filter|policy_violation/iu.test(stderr)) throw new FollowUpError("平台拒绝继续本次联系人调查");
    await reporting;
    report();
    await reporting;
    if (reportError) throw new FollowUpError("联系人搜索进度保存失败",{cause:reportError});
    if (signal.aborted && signal.reason?.name==="TimeoutError") throw new FollowUpError("联系人网页搜索超时");
    signal.throwIfAborted();
    if(exit!==0) {
      if(/not logged in|login required|model.{0,80}(?:not supported|unavailable)|connection|unexpected.eof|stream disconnected|workspace routing|HTTP 5\d\d/iu.test(problem+" "+stderr))
        throw new ContactExecutorUnavailable("本机联系人执行器登录、模型或连接不可用");
      throw new FollowUpError("本机联系人执行器异常退出");
    }
    if(!raw || !searches) throw new FollowUpError("本机联系人执行器没有交回可验证的联网调查");
    return {raw,searches,linkedinQueries:[...linkedinQueries],openedUrls:[...openedUrls]};
  } finally {
    signal.removeEventListener("abort",abort);
    await reporting;
  }
}
const contactPath = /contact|commercial|sales|services?[-_]clients?/iu;

export function codexContactReferenceUrls(sources: PublicPage[], website: string, attempted: string[], preferContact = false) {
  const host = hostname(website);
  const links = sources.filter(page => host && hostname(page.url) === host).flatMap(page =>
    page.links.flatMap(link => {
      if (!URL.canParse(link,page.url)) return [];
      const target = new URL(link,page.url);
      const url = urlKey(target.href);
      if (!url || hostname(url) !== host) return [];
      const path = target.pathname;
      if (/comit[eé][-_/]de[-_/]direction|executive[-_]committee|gouvernance|governance|[eé]quipe|(?:^|[/_-])team(?:$|[/_-])|management|leadership/iu.test(path))
        return [{url, priority:0}];
      if (/fiche[-_]technique|company[-_]profile|impressum|(?:mentions|informations)[-_]l[eé]gales/iu.test(path))
        return [{url, priority:1}];
      return contactPath.test(path) || /nos[-_]sites|our[-_]sites/iu.test(path) ? [{url, priority:2}] : [];
    }));
  const ranked = [...new Set([...links.sort((a,b) => a.priority-b.priority).map(link => link.url),...governanceReportLinks(sources).map(urlKey)])]
    .filter(url => url && !attempted.includes(url));
  const contact = preferContact && ranked.find(url=>contactPath.test(new URL(url).pathname));
  return (contact ? [contact,...ranked.filter(url=>url!==contact)] : ranked).slice(0,4);
}

/** Independently read the verified company site and its linked contact/governance pages. */
export async function collectKnownContactOriginals(website:string, deadline:AbortSignal,
  read: typeof readPublic = readPublic):Promise<PublicPage[]> {
  const url = urlKey(website);
  if (!url || deadline.aborted) return [];
  const signal = AbortSignal.any([deadline,AbortSignal.timeout(12_000)]);
  const sameSiteRead = async (target:string) => {
    const page = await (read === readPublic && /\.pdf$/iu.test(new URL(target).pathname)
      ? readPublicGovernancePdf(target,signal) : read(target,signal));
    if (hostname(page.url) !== hostname(target)) return;
    return {...page,url:target};
  };
  let home: PublicPage | undefined;
  try { home = await sameSiteRead(url); } catch { return []; }
  if (!home || signal.aborted) return home ? [home] : [];
  const links = codexContactReferenceUrls([home],url,[url],true).slice(0,3);
  const results = await Promise.allSettled(links.map(sameSiteRead));
  return [home,...results.flatMap(item=>item.status==="fulfilled" && item.value ? [item.value] : [])];
}

export async function researchContactsWithCodex(companyId:string,d:Dossier,_missing:string[],deadline:AbortSignal,
  _contactsOnly=false,round?:ContactSearchRound):Promise<CodexContactReceipt> {
  const rules=await readFile(template,"utf8");
  const fallback = round?.id === "contact-fallback";
  const fallbackRules = fallback ? [
    "这是补查轮。重点使用与首轮不同、服务端能独立复查的来源。对无法读取的旧地址不再重试。",
    "按目标主体分别实际搜索本地语的协会会员名录、企业对外服务门户和近期招聘启事。法语可用公司名加 nos adhérents、annuaire professionnel、espace client、recrute 或公司域名。优先打开并提交实质原文；企业门户对外商务分机、招聘邮箱分别输出用途。",
    "代际不清晰的关键人，用正式公告或已公开资料回传原文和已知日期，标 needs_review 或 historical。不要把转接当本人直联。",
  ].join("\n") : "";
  const input={company_id:companyId,company_name:d.name,country:d.country,city:d.city,website:d.website,
    address:d.addresses.map(a=>a.address),plant_sites:d.discoveryResult?.facilities?.map(s=>s.site)??[],
    registration:registration(d),missing_fields:round?.fields??[],
    ...(fallback ? {already_tried_urls:(round?.priorUrls ?? []).slice(-24)} : {}),
    existing_named_leads:displayedKeyContacts(d).map(person=>({name:person.name,title:person.role,source_url:person.sourceUrl}))};
  deadline.throwIfAborted();
  const knownSources = !fallback && round && d.website ? await collectKnownContactOriginals(d.website,deadline) : [];
  if (knownSources.length)
    await round?.observe({attempted:knownSources.map(page=>page.url),read:knownSources.map(page=>page.url),searches:0,models:0},knownSources);
  const focusedQuery = !fallback && round?.query ? "优先核实这条检索路线（按当地语言调整），并补查其余请求字段：" + protectResearchText(round.query) : "";
  const run=await runCodex([rules,fallbackRules,focusedQuery,"输入公司",protectResearchText(JSON.stringify(input))].filter(Boolean).join("\n\n"),d.name,
    AbortSignal.any([deadline,AbortSignal.timeout(fallback ? 145_000 : contactCodexBudgetMs)]),
    round ? (searches,opened,queries)=>round.observe({opened,queries,searches,models:1}) : undefined);
  let result: ReturnType<typeof parseCodexContactReceipt> | undefined;
  let protocolError: string | undefined;
  try { result=parseCodexContactReceipt(run.raw,companyId,d.name); }
  catch (error) { protocolError = error instanceof FollowUpError ? error.message : "联系人回执结构无效"; }
  const citations=result ? [...Object.values(result.field_evidence).flat(),...result.contacts.flatMap(p=>[...p.role_evidence,...p.channel_evidence])] : [];
  const proposed = [d.website,result?.website,...(result?.contacts ?? []).map(person=>person.routing?.url)].flatMap(url=>url ? [url] : []);
  const knownRoleSources = displayedKeyContacts(d).flatMap(person=>person.sourceUrl ? [person.sourceUrl] : []);
  const priorFailures = new Set((round?.priorUrls ?? []).map(urlKey).filter(url=>url && !round?.priorReadUrls?.includes(url)));
  const cached = new Map([...(round?.evidence ?? []),...knownSources].map(page=>[urlKey(page.url),page]));
  const knownUrls = knownSources.map(page=>page.url);
  const urls=[...new Set([...new Set(citations.map(citation=>urlKey(citation.url)).filter(Boolean))].slice(0,12)
    .concat(proposed,run.openedUrls,result?.visited_urls ?? [],round?.priorOpenedUrls ?? [],knownRoleSources).map(urlKey)
    .filter(url=>url && (!fallback || !priorFailures.has(url))))].slice(0,24);
  const attemptedFirstPass = [...new Set([...knownUrls,...urls])];
  await round?.observe({attempted:attemptedFirstPass,read:knownUrls,searches:run.searches,models:1});
  const sourceFailures: {url:string;reason:string}[] = [];
  const read = async (targets: string[]) => {
    const freshTargets = targets.filter(url=>!cached.has(url));
    const loaded = await Promise.allSettled(freshTargets.map(async url => {
      const page = await (/\.pdf$/iu.test(new URL(url).pathname) ? readPublicGovernancePdf(url, deadline) : readPublic(url, deadline));
      if (hostname(page.url) !== hostname(url)) throw new FollowUpError("来源跳转后的所属网站与回执不符");
      return {...page,url};
    }));
    const fresh = loaded.flatMap((item,index) => {
      if (item.status === "fulfilled") return [item.value];
      const error = item.reason;
      const code = error?.code ?? error?.cause?.code;
      const reason = typeof code === "string" ? code : String(error?.message ?? "").match(/^HTTP \d{3}/u)?.[0] ||
        error?.name || "来源读取失败";
      sourceFailures.push({url:freshTargets[index],reason:String(reason).slice(0,70)});
      return [];
    });
    return [...targets.flatMap(url=>cached.has(url) ? [cached.get(url)!] : []),...fresh];
  };
  const sources = await read(urls);
  await round?.observe({attempted:attemptedFirstPass,read:[...new Set([...knownUrls,...sources.map(page=>page.url)])],searches:run.searches,models:1},sources);
  const brand = key(d.name).replace(/(?:\s+(?:s a|s a r l|sa|sarl|ltd|limited|inc|llc|gmbh|plc))+$/u,"");
  const ownedHosts = new Set(sources.filter(page=>brand.length>=5 &&
    page.organizations?.some(org=>[key(d.name),brand].includes(key(org.name)) &&
      hostname(org.url)===hostname(page.url))).map(page=>hostname(page.url)));
  const navigationSite = d.website || [...sources].find(page=>ownedHosts.size===1 && ownedHosts.has(hostname(page.url)))?.url ||
    result?.website || "";
  const extras = codexContactReferenceUrls(sources, navigationSite, [...attemptedFirstPass,...priorFailures]);
  const additional = deadline.aborted ? [] : await read(extras);
  const originals = [...new Map([...knownSources,...sources,...additional].map(page=>[urlKey(page.url),page])).values()];
  const pages = originals.flatMap(page => [page,...appointmentPages(page,d.name)]);
  const attempted = [...attemptedFirstPass,...extras];
  await round?.observe({attempted,read:originals.map(page=>page.url),searches:run.searches,models:1},pages);
  if (!result) throw new FollowUpError("[response-schema] " + protocolError);
  const sourceRejections: NonNullable<CodexContactReceipt["sourceRejections"]> = {};
  const findings=codexContactFindings(result,d,pages,sourceRejections);
  const rawProposals = [result.website, result.company_email, result.switchboard,
    ...result.contacts.flatMap(person => [person.name, person.routing?.email, person.routing?.phone,
      person.direct_email, person.direct_phone])].filter(Boolean).length;
  return {findings,pages,attempted:attempted.length,sourceRejections,officeEmailReport:reportedOfficeEmail(result,d,attempted,sourceFailures),
    warnings:run.linkedinQueries.length ? undefined : ["公开人员来源的规定检索步骤尚未完成"],
    transport:{protocol:"company-array-v1",companyResults:1,topLevel:"array",responseSha256:sha(run.raw),
      templateSha256:sha(rules),skill:"key-role-explore",model:contactCodexModel,modelCalls:1,gapCount:result.gaps.length,
      executor:"codex",rawProposals,sourceReads:knownSources.length+originals.filter(page=>!cached.has(urlKey(page.url))).length,sourceReadFailures:sourceFailures.length,
      sourceFailures,
      rejectedBeforeVerification:rawProposals-findings.length,linkedinSearches:run.linkedinQueries.length,linkedinQueries:run.linkedinQueries,linkedinUrls:result.visited_urls.map(urlKey).filter(url=>
        url && /(?:^|\.)linkedin\.com$/iu.test(new URL(url).hostname)).slice(0,10),
      linkedinStatus:pages.some(page=>/(?:^|\.)linkedin\.com$/iu.test(new URL(page.url).hostname)) ? "original-read" :
        (run.linkedinQueries.length ? "searched-no-validated-original" : "not-observed"),receiptWrittenFrom:"model"}, contactResearchComplete:run.linkedinQueries.length>0};
}
