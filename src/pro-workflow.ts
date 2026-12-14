import { createProPrefetch } from "./pro-source-prefetch";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { z } from "zod";
import { agent, SearchLimitError } from "./agent";
import { AgentPolicyError } from "./agent-policy";
import { discoveryIntent, discoveryUrl } from "./company-discovery";
import { countConfirmedTargetDossiers, hostname, legalName as normalizedLegalName, mergeDossiers, normalized, registration as identityRegistration } from "./company-identity";
import { corroboratedWorkContacts } from "./contact-search-plan";
import { admitDisclosures, disclosedDossier, matchingPublicPage, matchesExcerpt, sameName, sourceRecordSupports } from "./disclosures";
import { categories, prepareDossier, type Disclosure, type Dossier, type ResearchInput } from "./domain";
import { enterpriseRating } from "./enterprise-rating";
import { applyEvidence, createPublicReader, verifyEvidence, type PublicPage } from "./historical-research/evidence";
import { keyContactOutcome, responsiblePeople } from "./key-contacts";
import { facilityEvidence } from "./operating-sites";
import { applyProCompanyChannels, proChannel, proChannelSources } from "./pro-company-channels";
import { protectResearchValue } from "./research-privacy";
import { declaredSiteOperator, operatorNoticeLinks } from "./site-operator-evidence";
import { datedPastRole, expiredContactNotice, sourceMarksSwitchboard } from "./contact-record-evidence";
import type { Store } from "./store";

const skillDirectory = new URL("../.agents/skills/customer-explore-pro/", import.meta.url);
const s = z.string();
const proof = z.object({sourceUrl:s,quote:s});
const fact = proof.extend({category:z.enum(categories),claim:s,eventDate:s});
const site = proof.extend({site:s,address:s,process:z.enum(["integrated","clinker","grinding","terminal","unknown"]),
  scope:z.enum(["network","idle","project","excluded","pending"]),date:s,capacity:s,operatorQuote:s});
const field = proof.extend({field:z.enum(["website","brandWebsite","address","person","role","workPhone","workEmail",
  "office","business","registration","ownership","finance","size","activity","project"]),
  value:s,name:s,purpose:s,date:s,entityQuote:s,contextQuote:s});
const fieldEvidence = proof.extend({entityQuote:s,contextQuote:s});
const sourcedValue = fieldEvidence.extend({value:s});
const companyAddress = sourcedValue.extend({type:z.enum(["registered","headquarters","office","branch","other"])});
const person = z.object({name:s,title:s.nullable(),evidence:fieldEvidence,
  work_email:sourcedValue.nullable(),work_phone:sourcedValue.nullable()});
const businessField = field.extend({field:z.enum(["brandWebsite","office","business","registration","ownership","finance","size","activity","project"])});
const project = proof.extend({project:s,projectId:s,location:s,scope:z.enum(["whole_plant","mixing","silos","dust_collection","automation","other"]),
  equipment:s,buyer:s,stage:z.enum(["open","investment","permit","installed","awarded","cancelled","rental","transfer","closed"]),
  eventDate:s,sourceDate:s,sourceDateQuote:s,entityQuote:s,responseRoute:s,deadline:s,nextQuestion:s});
const company = z.object({name:s,city:s,aliases:z.array(s),parent:s,registry:s,registration:s,registrationProof:proof,
  contactGap:s,sites:z.array(site),facts:z.array(fact),fields:z.array(field),projects:z.array(project),
  company_id:s.nullable().default(null),website:proChannel.nullable().default(null),company_email:proChannel.nullable().default(null),
  addresses:z.array(companyAddress).optional(),company_profile:sourcedValue.nullable().optional(),contacts:z.array(person).max(2).optional()});
export const proReceiptSchema = z.object({companies:z.array(company),coverage:s,nextDirections:z.array(s)});
export const proRequestSchema = proReceiptSchema.extend({companies:z.array(company.extend({
  company_id:s.nullable(),website:proChannel.nullable(),company_email:proChannel.nullable(),
  addresses:z.array(companyAddress),company_profile:sourcedValue.nullable(),contacts:z.array(person).max(2),
  fields:z.array(businessField),
}))});
type ProCompany = z.infer<typeof company>;
type ProReceipt = z.infer<typeof proReceiptSchema>;
type Checkpoint = {
  batch: number; completedBatches?: number; remaining: string[]; tried: string[]; coverage: string[];
  receipt?: ProReceipt; done: number;
  batchStartIds?: string[]; receiptLimited?: boolean; noNewBatches?: number; streakRunId?: string;
};
const noNewLimit = 5;
const noNewReason = "连续 5 个已完成批次没有新增企业档案，结束搜索并交付现有结果";
const toolLimitReason = "本批达到工具预算，保留已交卷资料";
const timedOut = (signal: AbortSignal) => signal.aborted && signal.reason?.name === "TimeoutError";
const record = (value: unknown) => value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
const text = (value: unknown) => typeof value === "string" ? value : "";
const safeItems = <T>(schema: z.ZodType<T>, value: unknown): T[] =>
  Array.isArray(value) ? value.flatMap(item => {
    const parsed = schema.safeParse(item);
    return parsed.success ? [parsed.data] : [];
  }) : [];

export function repairProReceipt(value: unknown, dropped: (where: string, companyIndex: number) => void, structured = false) {
  const envelope = Array.isArray(value) ? {companies:value,coverage:"",nextDirections:[]} : record(value);
  if (!envelope || !Array.isArray(envelope.companies)) return value;
  const companies = envelope.companies.flatMap((item, index) => {
    const row = record(item);
    if (!row || !text(row.name).trim() || row.company_id != null && typeof row.company_id !== "string") {
      dropped("company", index);
      return [];
    }
    const list = <T>(key: string, schema: z.ZodType<T>) => {
      const rows = row[key];
      const valid = safeItems(schema, rows);
      if (Array.isArray(rows) && valid.length !== rows.length) dropped(key, index);
      return valid;
    };
    const channel = (key: "website" | "company_email") => {
      const parsed = proChannel.nullable().safeParse(row[key] ?? null);
      if (!parsed.success) dropped(key, index);
      return parsed.success ? parsed.data : null;
    };
    const usingArrays = structured || ["addresses","contacts","company_profile"].some(key=>Object.hasOwn(row,key));
    const usefulValue = (datum: unknown,key:string) => {
      const parsed = sourcedValue.nullable().safeParse(datum ?? null);
      if (!parsed.success) dropped(key,index);
      return parsed.success && parsed.data?.value.trim() ? parsed.data : null;
    };
    const contacts = usingArrays && Array.isArray(row.contacts) ? row.contacts.flatMap(value => {
      const individual = record(value);
      const identity = fieldEvidence.safeParse(individual?.evidence);
      if (!individual || !text(individual.name).trim() || !identity.success) {
        dropped("contacts.evidence",index);
        return [];
      }
      return [{name:text(individual.name),title:text(individual.title) || null,evidence:identity.data,
        work_email:usefulValue(individual.work_email,"contacts.work_email"),
        work_phone:usefulValue(individual.work_phone,"contacts.work_phone")}];
    }).slice(0,2) : [];
    return [{...row, company_id:text(row.company_id) || null,name:text(row.name),city:text(row.city),parent:text(row.parent),registry:text(row.registry),
      registration:text(row.registration),registrationProof:proof.safeParse(row.registrationProof).data ?? {sourceUrl:"",quote:""},
      contactGap:text(row.contactGap),aliases:list("aliases",s),sites:list("sites",site),facts:list("facts",fact),
      fields:usingArrays ? list("fields",businessField) : list("fields",field),projects:list("projects",project),
      website:channel("website"),company_email:channel("company_email"),
      ...(usingArrays ? {addresses:list("addresses",companyAddress),company_profile:usefulValue(row.company_profile,"company_profile"),contacts} : {})}];
  });
  if (envelope.companies.length && !companies.length) return value;
  return {companies, coverage:text(envelope.coverage), nextDirections:safeItems(s,envelope.nextDirections)};
}
const durableStage = (value: unknown): Checkpoint => {
  const checkpoint = value && typeof value === "object" && "pro" in value ? value.pro as Checkpoint : undefined;
  return checkpoint && Array.isArray(checkpoint.remaining) && Array.isArray(checkpoint.tried) ?
    checkpoint : {batch:0,remaining:[],tried:[],coverage:[],done:0};
};
const origin = (url: string) => discoveryUrl(url);
export const coverageSources = (remarks: string[]) => [...new Set(remarks.flatMap(note =>
  [...note.matchAll(/https?:\/\/[^\s\[\]<>)，。；]+/giu)].map(hit=>origin(hit[0])).filter(Boolean)))];
const terms = (value:string) => value.normalize("NFKD").replace(/\p{M}/gu,"").toLowerCase()
  .replace(/[^\p{L}\p{N}]+/gu," ").trim();
const contains = (text: string, part: string) => !!terms(part) && ` ${terms(text)} `.includes(` ${terms(part)} `);
const safeProof = ({sourceUrl,quote}: z.infer<typeof proof>) => origin(sourceUrl) && quote.trim().length >= 16;
const prospective = /\b(?:would|will|propos\w*|not yet|not currently|under construction|planned|expected to)\b|拟建|尚未投产|预计投产|chưa vận hành|dự kiến/iu;
const actualProduction = /\b(?:produces? (?:portland )?cement|manufactures? (?:portland )?cement|operates? continuously|is in production|actual (?:clinker|cement) production)\b|正在生产|实际产量|sản lượng thực tế|đang vận hành/iu;
const lossOfOperation = /\b(?:closed|ceased|not operating|suspended|former|transfer terminal|landowner)\b|已停产|关停|ngừng sản xuất/iu;

function locallyLinkedSite(plant: z.infer<typeof site>, employer:string, page:Pick<PublicPage,"text"> | undefined) {
  if (!page || !plant.operatorQuote || !contains(plant.operatorQuote, employer) || !contains(plant.operatorQuote, plant.site) ||
      !contains(plant.quote,plant.site) || !actualProduction.test(plant.quote) ||
      prospective.test(plant.quote) || lossOfOperation.test(plant.quote + "\n" + plant.operatorQuote)) return false;
  const key = (value:string) => value.normalize("NFKC").toLowerCase().replace(/\s+/gu," ").trim();
  const body = key(page.text);
  const operator = key(plant.operatorQuote), activity = key(plant.quote);
  const left = body.indexOf(operator), right = body.indexOf(activity);
  if (left < 0 || right < left || right - left - operator.length > 500) return false;
  const context = body.slice(left,right+activity.length);
  const subsequent = body.slice(right+activity.length).split(/[.。;；]/u);
  return !lossOfOperation.test(context) &&
    !subsequent.some(line=>contains(line,plant.site) && lossOfOperation.test(line)) &&
    !/\b(?:operated by|current operator|new operator|transferred to)\b/iu.test(body.slice(left+operator.length,right));
}

function usableSites(data: ProCompany) {
  return data.sites.filter(site => site.site.trim() && (safeProof(site) || Boolean(origin(site.sourceUrl))));
}

const addressType = {registered:"注册地址",headquarters:"公司总部地址",office:"办公地址",branch:"分支机构地址",other:"公开营业地址"};
function structuredFields(data:ProCompany): z.infer<typeof field>[] {
  const fields = [...data.fields];
  for (const address of data.addresses ?? [])
    fields.push({...address,field:"address",name:"",purpose:addressType[address.type],date:""});
  if (data.company_profile)
    fields.push({...data.company_profile,field:"business",name:"",purpose:"公开企业画像",date:""});
  for (const contact of data.contacts ?? []) {
    if (!contact.name.trim()) continue;
    const details = {name:contact.name,date:"",purpose:contact.title ?? "公开工作联系方式"};
    fields.push({...contact.evidence,...details,field:contact.title ? "role" : "person",value:contact.title ?? contact.name});
    if (contact.work_email) fields.push({...contact.work_email,...details,field:"workEmail"});
    if (contact.work_phone) fields.push({...contact.work_phone,...details,field:"workPhone"});
  }
  return fields;
}

const channelKey = (value:string)=>value.includes("@") ? value.trim().toLowerCase() : value.replace(/\D/gu,"");
function plantRoleMatches(title:string, role:string, operatorQuote:string) {
  if (sameName(title,role)) return true;
  const [profession,site,...rest]=title.split(/\s*,\s*|\s+[-–—]\s+/u);
  return Boolean(!rest.length && site && sameName(profession,role) && operatorQuote.split(/\r?\n/u)
    .slice(1).some(line=>sameName(line.trim(),site)));
}

function confirmedPhone(a:string,b:string) {
  const first=channelKey(a), second=channelKey(b);
  if (first===second && first.length>=7) return true;
  const national=(local:string,international:string)=>local.trim().startsWith("0") && international.trim().startsWith("+") &&
    channelKey(local).length>=9 && channelKey(international).slice(-channelKey(local).length+1)===channelKey(local).slice(1) &&
    channelKey(international).length-channelKey(local).length+1<=3;
  return national(a,b) || national(b,a);
}

function newsletterMailbox(page:PublicPage,operator:string,scope:string,name:string,role:string,mail:string,phones:string[]) {
  if (!/(?:\.pdf(?:[/?#]|$)|#page=\d+$)/iu.test(page.url) || !scope || !phones.length) return "";
  const local=mail.split("@")[0].replace(/[._+-]+/gu," ");
  const names=terms(name).split(" ").filter(token=>!["dr","prof","mr","ms","mme"].includes(token));
  if (names.length<2 || terms(local)!==[names[0],names.at(-1)].join(" ")) return "";
  const literal = (text:string) => text.trim().split(/\s+/u)
    .map(word=>word.replace(/[.*+?^${}()|[\]\\]/gu,"\\$&")).join("\\s+");
  const header = new RegExp("(?<![\\p{L}\\p{N}])"+literal(operator)+"\\s+[-–—]\\s+"+
    literal(scope)+"(?![\\p{L}\\p{N}])","giu");
  for (const anchor of page.text.matchAll(header)) {
    const quote=page.text.slice(anchor.index,anchor.index+420);
    const identity=new RegExp(literal(name),"iu").exec(quote);
    const roleArea=identity ? quote.slice(identity.index+identity[0].length).split(/\b(?:tel\.?|telefon|phone)\s*[:+\d]/iu,1)[0] : "";
    const sameDuty = (value:string) => terms(value).replace(/\b(\p{L}+)(?:leiterin|leiter|leitung)\b/gu,"$1leitung");
    if (!identity || !contains(sameDuty(roleArea),sameDuty(role)) ||
        !quote.split(/[\s;,]+/u).some(token=>token.toLowerCase()===mail) ||
        prospective.test(quote) || /former|ehemalig|ancien|recruit|privacy|press contact/iu.test(quote)) continue;
    const listed=[...quote.matchAll(/(?:tel\.?|telefon|phone)\s*:?\s*(\+?\s*\d[\d ()-]{6,23}\d)/giu)].map(match=>match[1]);
    if (phones.some(phone=>listed.some(number=>confirmedPhone(number,phone)))) return quote;
  }
  return "";
}
function independentlyReadFields(d:Dossier,data:ProCompany,pages:Map<string,PublicPage>) {
  const legal = [...new Set(pages.values())].flatMap(page=>{
    const proof=declaredSiteOperator(d,page,true);
    return proof ? [proof] : [];
  });
  const hosts = new Set(legal.map(proof=>hostname(proof.value)));
  const operator = hosts.size===1 ? legal[0] : undefined;
  const host=hostname(operator?.value ?? "");
  const disclosures:Disclosure[]=[];
  const recommendations: NonNullable<import("./domain").ContactFollowup["keyContactRecommendations"]>=[];
  const add = (field:Disclosure["field"],value:string,sourceUrl:string,quote:string,name="",purpose="") =>
    disclosures.push({field,value,subject:d.name,name,purpose,date:"",sourceUrl,quote,originalRead:true});
  if (operator) {
    add("website",operator.value,operator.sourceUrl,operator.quote);
    for (const address of data.addresses ?? []) {
      const parts = address.value.split(",").map(part=>part.trim());
      const tail = parts.slice(0,-1).join(", ");
      const exact = contains(operator.quote,address.value) ? address.value :
        parts.length>=3 && /^\p{L}[\p{L} .-]{1,40}$/u.test(parts.at(-1) ?? "") &&
          /\d/u.test(tail) && d.city && contains(tail,d.city) && contains(operator.quote,tail) ? tail : "";
      if (exact) add("address",exact,operator.sourceUrl,operator.quote,"",addressType[address.type]);
    }
    const page=[...pages.values()].find(page=>page.url===operator.sourceUrl);
    const mailbox=data.company_email?.value.trim() ?? "";
    if (/^(?:info|contact|office|kontakt|contato|contacto)@[\p{L}\p{N}.-]+\.[a-z]{2,}$/iu.test(mailbox) &&
        hostname("https://"+mailbox.split("@")[1])===host && operator.quote.toLowerCase().includes(mailbox.toLowerCase()) &&
        page?.links.some(link=>link.split("?")[0].toLowerCase()==="mailto:"+mailbox.toLowerCase())) {
      add("office",mailbox,operator.sourceUrl,operator.quote,d.name,"官方企业公邮");
      disclosures.at(-1)!.officialCompanyChannel=true;
    }
  }
  for (const contact of data.contacts ?? []) {
    const name=contact.name.trim(), role=contact.title?.trim();
    if (!role || !host) continue;
    const candidatePages = [...new Set(pages.values())].filter(page=>hostname(page.url)===host &&
      page.operatorContact && sameName(page.operatorContact.operator,d.name) && page.labelledStaff?.length &&
      !expiredContactNotice(page) && !datedPastRole(d,{name,role,sourceUrl:page.url}));
    const rows = candidatePages.flatMap(page=>(page.labelledStaff ?? []).filter(row=>
      sameName(row.name,name) && plantRoleMatches(role,row.role,page.operatorContact!.quote)).map(row=>({page,row})));
    if (!rows.length) continue;
    const preferred=rows.find(x=>origin(x.page.url)===origin(contact.evidence.sourceUrl)) ?? rows[0];
    const provenRole=preferred.row.role;
    add("role",provenRole,preferred.page.url,preferred.row.quote,name,provenRole);
    if (/\b(?:werkleiter|werksleiter|betriebsleiter|immissionsschutzbeauftragter|plant manager|procurement director)\b/iu.test(provenRole))
      recommendations.push({name,sourceUrl:preferred.page.url,reason:"官方厂部联系页列明该法人的现任管理或职能职责",
        authority:"functional_lead",authorityQuote:provenRole});
    for (const [field,claimed,kind] of [["workPhone",contact.work_phone,"phones"],["workEmail",contact.work_email,"emails"]] as const) {
      if (!claimed?.value.trim()) continue;
      const key=channelKey(claimed.value);
      if (!key || field==="workEmail" && (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/u.test(key) ||
          /^(?:info|office|contact|sales|procurement|press|support|privacy|hr)(?:[._+-][^@]*)?@/iu.test(key) ||
          hostname("https://"+key.split("@")[1])!==host)) continue;
      const hit=rows.find(({page,row})=>row[kind].some(value=>channelKey(value)===key) &&
        !page.labelledStaff?.some(other=>!sameName(other.name,name) && other[kind].some(value=>channelKey(value)===key)) &&
        (field!=="workPhone" || !page.operatorContact?.phones.some(value=>channelKey(value)===key) &&
          !sourceMarksSwitchboard({text:page.contactText ?? page.text},claimed.value)));
      if (hit) {
        add(field,claimed.value,hit.page.url,hit.row.quote,name,provenRole);
      } else if (field==="workEmail") {
        const page=[...pages.values()].find(page=>origin(page.url)===origin(claimed.sourceUrl) && hostname(page.url)===host);
        const scope=preferred.page.operatorContact!.quote.split(/\r?\n/u)[1]?.trim() ?? "";
        const phones=preferred.row.phones.filter(value=>!preferred.page.operatorContact!.phones.some(shared=>confirmedPhone(value,shared)) &&
          !sourceMarksSwitchboard({text:preferred.page.contactText ?? preferred.page.text},value));
        const quote=page && newsletterMailbox(page,d.name,scope,name,provenRole,key,phones);
        if (page && quote) add(field,claimed.value,page.url,quote,name,provenRole);
      }
    }
  }
  return {operator,disclosures,recommendations};
}

function boundCompany(data: ProCompany, known: ReadonlyMap<string,Dossier>) {
  const bound = data.company_id ? known.get(data.company_id) : undefined;
  const rejected = data.company_id != null && (!bound || normalizedLegalName(bound.name) !== normalizedLegalName(data.name.trim()) ||
    (bound.city && data.city && normalized(bound.city) !== normalized(data.city)));
  return {bound,rejected};
}

function upcomingSourceUrls(data: ProCompany, known: ReadonlyMap<string,Dossier>) {
  const {bound,rejected} = boundCompany(data,known);
  if (rejected || !data.name.trim()) return [];
  const sites = usableSites(data);
  const channels = proChannelSources(data);
  const facts = data.facts.filter(safeProof);
  const fields = structuredFields(data).filter(safeProof);
  if (!bound && !sites.length && !facts.length && !channels.length && !fields.length) return [];
  return [
    ...channels,
    ...sites.map(item=>item.sourceUrl),
    ...data.projects.filter(safeProof).map(item=>item.sourceUrl),
    ...facts.map(item=>item.sourceUrl),
    ...fields.filter(item=>item.value.trim()).map(item=>item.sourceUrl),
  ].map(origin).filter(Boolean);
}

async function persistCompany(store: Store, id: string, input: ResearchInput, data: ProCompany, read: ReturnType<typeof createPublicReader>,
  pages: Map<string, PublicPage>, signal: AbortSignal, known: ReadonlyMap<string,Dossier>) {
  const sites = usableSites(data);
  const legalName = data.name.trim();
  const {bound,rejected: badBinding} = boundCompany(data,known);
  if (badBinding) {
    await store.event(id,"pro_company_binding_rejected","回执中的企业编号与已知法人不对应",{companyId:data.company_id});
    return;
  }
  const inputFields = structuredFields(data);
  if (!legalName || (!bound && !sites.length && !data.facts.some(safeProof) && !proChannelSources(data).length &&
      !inputFields.some(safeProof))) return;
  const registration = data.registration.trim();
  const relationships: NonNullable<NonNullable<Dossier["discoveryResult"]>["relationships"]> =
    sites.map(site => ({kind:"site",name:site.site,sourceUrl:origin(site.sourceUrl)}));
  const discovered = [...data.facts.filter(safeProof),...sites.filter(safeProof)].map(item => ({
    sourceUrl:origin(item.sourceUrl),quote:item.quote,basis:"lead" as const,supports:"both" as const,
  }));
  const proposal = prepareDossier({
    name:legalName,aliases:[],country:input.country,city:data.city,website:"",identityEvidence:"公开来源待核",
    business:"",fit:"厂址与实际运营法人按原文核验",match:"pending",depth:"incomplete",
    addresses:[],contacts:[],size:"",activity:"",lastActivityDate:"",procurementRole:"",opportunity:"",
    score:null,grade:"待评估",reasons:[],tags:["Pro 水泥厂址盘点"],suggestion:"",
    facts:data.facts.filter(safeProof).map(item => ({...item,sourceUrl:origin(item.sourceUrl),kind:"fact"})),gaps:[],
    projectSignals:data.projects.filter(safeProof).map(item=>({...item,sourceUrl:origin(item.sourceUrl)})),
    discoveryResult:{status:"pending",evidence:discovered,relationships,operatingStatus:"pending"},
  });
  const fields = inputFields.filter(item=>safeProof(item) && item.value.trim()).map(item => ({
    ...item,sourceUrl:origin(item.sourceUrl),subject:legalName,originalRead:true as const,
  }));
  const additional = [...sites.map(item=>item.sourceUrl),...fields.map(item=>item.sourceUrl),data.registrationProof.sourceUrl,...proChannelSources(data)]
    .map(origin).filter(Boolean);
  let verified: Dossier;
  try {
    verified = timedOut(signal) ? applyEvidence(proposal,pages,[]) : await verifyEvidence(store,id,proposal,signal,[],read,
      {pages,urls:additional,priorityUrls:proChannelSources(data).map(origin)});
  } catch (error) {
    if (!timedOut(signal) || (await store.run(id))?.cancel_requested) throw error;
    verified = applyEvidence(proposal,pages,[]);
  }
  if (timedOut(signal) && (await store.run(id))?.cancel_requested) signal.throwIfAborted();
  if (!signal.aborted && data.contacts?.length && ![...pages.values()].some(page=>declaredSiteOperator(proposal,page,true))) {
    const contactHosts = new Set(data.contacts.map(contact=>hostname(contact.evidence.sourceUrl)));
    const links = operatorNoticeLinks([...pages.values()].filter(page=>contactHosts.has(hostname(page.url)) ||
      hostname(data.website?.value ?? "") === hostname(page.url))).filter(url=>!matchingPublicPage(pages,url)).slice(0,2);
    for (const url of links) {
      try { pages.set(url,await read(url,signal,true)); additional.push(url); }
      catch { if (signal.aborted) break; }
    }
  }
  const pageFor = (url:string) => matchingPublicPage(pages,origin(url));
  const readQuote = (url:string,quote:string) => {
    const page = pageFor(url);
    return !!(page && quote.trim() && matchesExcerpt({text:page.text},quote));
  };
  const registrationBacked = registration && data.registry.trim() && safeProof(data.registrationProof) &&
    contains(data.registrationProof.quote,legalName) && contains(data.registrationProof.quote,registration) &&
    readQuote(data.registrationProof.sourceUrl,data.registrationProof.quote);
  const facilities = sites.map(item => {
    const sourceUrl = origin(item.sourceUrl);
    const candidate = {name:legalName,location:item.site,website:"",reason:"",
      discoveryRecord:{legalName,registry:"",registrationId:"",relationships:[{kind:"site" as const,name:item.site,sourceUrl}],
        evidence:[{sourceUrl,quote:item.quote,basis:"original" as const,supports:"both" as const}]}};
    const originalMatches = !!safeProof(item) && readQuote(sourceUrl,item.quote);
    const sourceFacts = verified.facts.filter(fact => contains(fact.quote,item.site));
    const ordinary = facilityEvidence(candidate,{...verified,facts:sourceFacts},pages).find(facility =>
      sameName(facility.site,item.site) && facility.status==="operating");
    const local = ordinary?.verification === "executor" && ordinary.operatorQuote;
    const fullClause = ordinary && readQuote(ordinary.sourceUrl,ordinary.quote) &&
      contains(ordinary.quote,legalName) && contains(ordinary.quote,item.site) && !prospective.test(ordinary.quote);
    const linked = locallyLinkedSite(item,legalName,pageFor(sourceUrl));
    const authority = (local || fullClause) ? ordinary : linked ?
      {date:"",capacity:"",operatorQuote:item.operatorQuote,sourceUrl,quote:item.quote} : undefined;
    const status = item.scope === "network" && item.process !== "terminal" && authority ? "operating" :
      originalMatches && (item.scope === "project" && /建设|拟建|construct|planned|propos|projekt/iu.test(item.quote)) ? "project" :
      originalMatches && /closed|shutdown|ceased|停产|关停|desativad|ngừng sản xuất/iu.test(item.quote) ? "closed" :
      originalMatches && item.process === "terminal" && /terminal|packaging|distribution|中转|包装/iu.test(item.quote) ?
        "non_production" : "pending";
    const address = item.address && originalMatches && contains(item.quote,item.address) ? item.address : "";
    return {
      id:[normalized(input.country),normalized(item.site),normalized(address || data.city)].filter(Boolean).join(":"),
      site:item.address && contains(item.quote,item.address) ? `${item.site} · ${item.address}` : item.site,
      date:authority?.date ?? "",process:item.process,
      capacity:item.capacity && originalMatches && contains(item.quote,item.capacity) ? item.capacity : authority?.capacity ?? "",
      sourceUrl:status==="operating" ? authority!.sourceUrl : sourceUrl,
      quote:status==="operating" ? authority!.quote : item.quote,status,
      ...(status==="operating" ? {verification:"executor" as const,operatorQuote:authority?.operatorQuote ?? item.quote} : {}),
    } satisfies NonNullable<NonNullable<Dossier["discoveryResult"]>["facilities"]>[number];
  });
  const uniqueFacilities = [...new Map(facilities.map(item=>[item.id,item])).values()];
  const active = uniqueFacilities.filter(item=>item.status==="operating");
  const intakeRequiresPurchase = discoveryIntent(input).purchase === "required";
  const purchaseBacked = verified.purchaseAssessment?.category === "open" || verified.purchaseAssessment?.category === "project";
  const match = active.length && (!intakeRequiresPurchase || purchaseBacked) ? "matched" : "pending";
  const readPages = new Set([...pages.keys()]);
  const channelFields = new Set(["person","role","workPhone","workEmail","office"]);
  if (bound?.website) {
    verified.website = bound.website;
    verified.websiteEvidence = bound.websiteEvidence;
  }
  const websiteContext = applyProCompanyChannels(verified,{website:data.website},pages);
  const rejected: {field:string;url:string;reason:string}[]=[];
  const accepted = admitDisclosures(websiteContext,fields.map(item => {
    if ((item.field === "address" || item.field === "business") &&
        contains(item.quote,legalName) && readQuote(item.sourceUrl,item.quote))
      return {...item,entityQuote:"",contextQuote:""};
    if (!channelFields.has(item.field) || !item.entityQuote || !contains(item.entityQuote,legalName)) return item;
    const page = pageFor(item.sourceUrl);
    if (!page || !readQuote(item.sourceUrl,item.entityQuote) || !readQuote(item.sourceUrl,item.quote)) return item;
    if (contains(item.quote,legalName)) return {...item,entityQuote:"",contextQuote:""};
    if (item.contextQuote && sourceRecordSupports(page,item.sourceUrl,legalName,item.quote,item.entityQuote,item.contextQuote) &&
        contains(item.contextQuote,legalName) && contains(item.contextQuote,item.quote))
      return {...item,quote:item.contextQuote,entityQuote:"",contextQuote:""};
    return item;
  }),pages,result=>rejected.push(result));
  const proven = independentlyReadFields(proposal,data,pages);
  accepted.disclosures = [...(accepted.disclosures ?? []),...proven.disclosures];
  if (!accepted.website && proven.operator) {
    accepted.website=proven.operator.value;
    accepted.websiteEvidence={sourceUrl:proven.operator.sourceUrl,quote:proven.operator.quote};
  }
  const ownership = accepted.facts.find(item=>contains(item.quote,legalName) && contains(item.quote,data.parent) &&
    /subsidiary|owned by|sharehold|parent company|属[于於]|股东|子公司|thuộc|filiale|subsidiari/iu.test(item.quote));
  if (data.parent.trim() && ownership)
    relationships.push({kind:"group",name:data.parent.trim(),sourceUrl:ownership.sourceUrl});
  const aliases = data.aliases.filter(alias=>alias.trim() && !sameName(alias,data.parent) &&
    accepted.facts.some(item=>item.category==="主体与地点" && contains(item.quote,legalName) && contains(item.quote,alias) &&
      /trading as|also known as|formerly called|abr[eé]g[eé]|gọi tắt là|曾用名|简称/iu.test(item.quote)));
  const explicitProfile = accepted.disclosures?.find(item=>item.field==="business" && item.purpose==="公开企业画像");
  const base = corroboratedWorkContacts({
    ...accepted, aliases, match, business:explicitProfile?.value || verified.facts.map(fact=>fact.claim).filter(Boolean).join("；"),
    researchStatus:"Pro 已调查",
    activity:active.length ? "活跃" : "",lastActivityDate:active.map(item=>item.date).sort().at(-1) ?? "",
    identityEvidence:active.length ? "已按公开原文核对运营法人及生产厂址" : "有来源线索，运营法人或在产证据待核",
    discoveryResult:{status:match === "matched" ? "source-supported" : "pending", evidence:discovered.map(item=>({
      ...item,basis:readQuote(item.sourceUrl,item.quote) ? "original" : "lead",
    })),registrationKey:registrationBacked ? `${normalized(data.registry)}:${normalized(registration)}` : undefined,
      relationships,facilities:uniqueFacilities,operatingStatus:active.length ? "operating" : "pending"},
    sourceReviews:[...new Set(additional)].map(url=>({url,checkedByExecutor:readPages.has(url),
      outcome:readPages.has(url) ? "read" as const : "blocked" as const,detail:readPages.has(url) ? "Pro 公开原文" : "原文未能独立读取"})),
    gaps:[...verified.gaps,
      ...(intakeRequiresPurchase && !purchaseBacked ? [{category:"项目与采购角色" as const,status:"待更新" as const,detail:"采购是入选条件，当前未独立核实采购资格",attempts:additional.slice(0,4)}] : []),
      ...(data.contactGap.trim() ? [{category:"联系渠道" as const,status:"待更新" as const,detail:data.contactGap,attempts:additional.slice(0,4)}] : [])],
  },pages);
  if (bound?.website) {
    base.website = bound.website;
    base.websiteEvidence = bound.websiteEvidence;
  }
  if (bound) {
    const before = identityRegistration(bound), now = identityRegistration(base);
    if (before && now && before !== now) {
      await store.event(id,"pro_company_binding_rejected","企业编号与核实登记号冲突",{companyId:data.company_id});
      return;
    }
    base.disclosures = [...(bound.disclosures ?? []).filter(item=>item.field === "website" || item.officialCompanyChannel), ...(base.disclosures ?? [])];
  }
  const current = disclosedDossier(applyProCompanyChannels(base,data,pages));
  const dossier = bound ? mergeDossiers(bound,current) : current;
  if (!bound && !sites.length && !data.facts.some(safeProof) && !dossier.website &&
      !dossier.disclosures?.length) {
    await store.event(id,"pro_company_omitted","回执未提供可核实的企业资料",{name:legalName,rejected,sourceUrls:[...new Set(additional)]});
    return;
  }
  dossier.keyContacts = keyContactOutcome(responsiblePeople(dossier,proven.recommendations,pages),"not_needed",dossier);
  dossier.enterpriseRating = enterpriseRating(dossier);
  const saved = await store.save(id,dossier,false,data.company_id ?? undefined);
  const finalDisclosures=(saved.dossier.disclosures ?? []).filter(item=>item.originalRead && !item.scope &&
    normalizedLegalName(item.subject)===normalizedLegalName(legalName));
  const admitted=[...new Map(finalDisclosures.map(item=>[
    JSON.stringify([item.field,item.sourceUrl]),{field:item.field,url:item.sourceUrl},
  ])).values()];
  const channels=(["website","company_email"] as const).flatMap(fieldName=>{
    const claim=data[fieldName];
    if (!claim?.value.trim()) return [];
    const field=fieldName==="website" ? "website" : "office";
    const match=finalDisclosures.find(item=>item.field===field &&
      (field==="website" ? item.value===claim.value || hostname(item.value)===hostname(claim.value) :
        item.officialCompanyChannel && item.value.trim().toLowerCase()===claim.value.trim().toLowerCase()));
    const url=origin(claim.sourceUrl);
    const reason=match ? "" : claim.scope!=="company" ? "回执标明属于其他范围" :
      !pageFor(url) ? "未能独立读取回执来源" : "官网或邮箱未通过法人归属及原文核验";
    return [{field:fieldName,requestedSource:url,acceptedSource:match?.sourceUrl ?? "",reason}];
  });
  await store.event(id,"pro_company_saved",`Pro 已保存研究档案：${legalName}`,{
    companyId:saved.company_id,sites:uniqueFacilities.length,operating:active.length,accepted:admitted,rejected,channels,
    sources:[...new Set(additional)].map(url=>({url,read:Boolean(pageFor(url))})),
  });
  return {companyId:saved.company_id,
    audit:{accepted:admitted,rejected,channels}};
}

export async function runProResearch({store,run,signal,stage,invoke,read}: {
  store:Store;run:{id:string;input:ResearchInput;checkpoint:unknown};signal:AbortSignal;
  stage:(message:string)=>Promise<void>;invoke:typeof agent;read:ReturnType<typeof createPublicReader>;
}) {
  const {id,input} = run;
  const files = ["SKILL.md","references/research.md","references/output.md"];
  const instructions = await Promise.all(files.map(name=>readFile(new URL(name,skillDirectory),"utf8")));
  const sha256 = createHash("sha256").update(instructions[0]).digest("hex");
  const resourceSha256 = createHash("sha256").update(JSON.stringify(instructions)).digest("hex");
  await store.event(id,"workflow_selected","采用 customer-explore-pro 水泥厂址研究",{workflow:"customer-explore-pro",sha256,resourceSha256,files});
  const checkpoint = durableStage(run.checkpoint);
  // A deliberate continuation creates a new task. Keep a streak interrupted
  // before its limit, but let a new task work after the parent already stopped.
  if (checkpoint.streakRunId && checkpoint.streakRunId !== id && (checkpoint.noNewBatches ?? 0) >= noNewLimit)
    checkpoint.noNewBatches = 0;
  const save = () => store.checkpoint(id,{pro:checkpoint});
  const pages = new Map<string,PublicPage>();
  const intent = discoveryIntent(input);
  let stop = "";
  const fetchCards = () => store.cards(id) as Promise<{id:string;dossier:Dossier}[]>;
  let lastSavedCards: Awaited<ReturnType<typeof fetchCards>> | undefined;
  const updateProgress = async () => {
    const cards = lastSavedCards ?? await fetchCards();
    lastSavedCards = undefined;
    const confirmed = countConfirmedTargetDossiers(cards.map(card=>card.dossier),false);
    await store.event(id,"discovery",`Pro 现有 ${cards.length} 档，已证在产法人 ${confirmed} 家`,{count:cards.length});
    await store.event(id,"target_progress","Pro 按去重运营法人计数",{confirmed,requireTwoRounds:false});
    return {cards,confirmed};
  };
  try {
    while (!stop) {
      signal.throwIfAborted();
      const state = await updateProgress();
      if (!checkpoint.receipt && state.confirmed >= input.target) break;
      if (!checkpoint.receipt) {
        if ((checkpoint.noNewBatches ?? 0) >= noNewLimit) { stop = noNewReason; break; }
        const direction = checkpoint.remaining.shift();
        if (checkpoint.batch && !direction) { stop = "返回的独立来源方向已查完或未提供后续方向"; break; }
        if (direction) checkpoint.tried.push(normalized(direction));
        checkpoint.batch++;
        checkpoint.batchStartIds = state.cards.map(card=>card.id);
        const scope = {input,direction:direction ?? "从国家或地区范围的行业和监管厂址底表开始",
          known:state.cards.map(({id:company_id,dossier})=>({company_id,operator:dossier.name,city:dossier.city,
            sites:dossier.discoveryResult?.facilities?.map(site=>site.site) ?? []})),
          remainingTarget:Math.max(1,input.target-state.confirmed),intent};
        await stage(`Pro 厂址与运营法人调查 · 第 ${checkpoint.batch} 批`);
        const discoveryStarted = Date.now();
        const batchGuide = checkpoint.batch === 1
          ? "首批快速回执：最多 3 家。从可覆盖多厂的原始底表取证，优先交已查到的运营法人和厂址；约做 8–12 次网页操作后整理交卷。未到三家也可交卷并列后续方向，不等待补齐非硬条件字段。采购或用户指定的硬条件仍须保留原文核验。必需数组无发现时用空数组，保留已有可靠事实和联系方式。后续方向可包含按用户硬条件补证和丰富已收录的公司。"
          : "后续每批最多 8 家，沿独立来源继续补漏；不要为填满批次而重复核查。";
        const prompt = `${instructions.join("\n\n")}

按以上 Pro 原生方法使用公开网页研究。产品工作台负责存档和生成原有格式 Excel，本次只交结构化回执，禁止写文件、发邮件、登录或使用非授权工具。目标按运营法人去重，同一企业多个物理厂址写进同一 companies 条目的 sites，不把集团、品牌、土地业主或承包商当运营人。先用覆盖多家厂址的权威底表，再沿独立行业和监管来源补漏。${batchGuide}
如果本次用户仅要名单，不额外查人员。若要调查，把已经查到的主体、规模、经营、项目设备和具名工作联系在同一批交卷，避免另起通用工作流。采购为硬条件时保留原文和响应窗口，宁可待核。
保留运营法人、物理站名、实际生产动作与日期的可定位原文，尽量同一连续引文，分栏公告填写同一段中厂址的 operatorQuote。设计能力、认证、建设许可、计划或纯转运不是在产。有明确停产、新旧经营者或证据冲突时写对应范围。字段必须有直接公开网址和原文，未知填空；无网址的资料不作为事实。现任本人联系、企业通用与集团转接分别填写，电话号码未实拨。登记号或集团名称只有确有证据才填。仍开放的设备采购或明确已批准的具体投资，分别填写 projects，保留同主体、厂址、设备、日期和买方证据。企业类型及地区需符合输入，跳过已核厂址；已有运营法人另有新厂址证据时可复用该法人、只交新增厂址，不用重新调查整家。coverage 写真实来源范围及未核原因，nextDirections 只列实际独立、尚未搜过的有效公开来源方向。按回执字段逐项交。
${JSON.stringify(scope)}`;
        const dropped: {where:string;index:number}[] = [];
        const repair = (value: unknown) => repairProReceipt(value,(where,index)=>dropped.push({where,index}));
        const observeOutput = async (envelope: unknown, sha256:string, original?:{text:string;redacted:boolean}) => {
          const inserted = await store.db.query(
            `INSERT INTO pro_batch_receipts(run_id,batch,envelope,original_sha256,raw_response,raw_redacted) VALUES($1,$2,$3,$4,$5,$6)
             ON CONFLICT(run_id,batch) DO NOTHING RETURNING batch`,[id,checkpoint.batch,JSON.stringify(envelope),sha256,original?.text ?? null,original?.redacted ?? null]);
          if (inserted.rows.length) await store.event(id,"pro_batch_receipt_saved","Pro 结构化原始回执已保存",
            {batch:checkpoint.batch,sha256,sourceTextFiltered:original?.redacted ?? false});
        };
        const receiptInstructions = "接口为兼容结构化输出使用 {companies,coverage,nextDirections} 信封。companies 是实际交付的运营法人数组。已知企业原样返回 known 里的 company_id、法人名和城市，新企业由存档阶段分配编号，此处填 null。website、company_email、company_profile 未知填 null；addresses 与 sites 分开；contacts 最多两位，每人独立提交 name、title、evidence、work_email、work_phone。字段存在则附归属及本人原文，未知填 null，只有已证姓名可保留。禁止把个人渠道、个人姓名职位及公司地址塞进 fields。官网与企业公邮需提供同区段法人和值；集团官网、目录、本人邮箱和历史邮箱不能充作正式企业字段。";
        try {
          const archived = (await store.db.query<{envelope:unknown}>("SELECT envelope FROM pro_batch_receipts WHERE run_id=$1 AND batch=$2",
            [id,checkpoint.batch])).rows[0];
          const recovered = archived ? proReceiptSchema.safeParse(repair(archived.envelope)) : undefined;
          if (recovered?.success) {
            checkpoint.receipt = recovered.data;
            await store.event(id,"pro_batch_receipt_recovered","接续已保存的企业回执，未重复启动检索",{batch:checkpoint.batch});
          } else {
            checkpoint.receipt = await invoke(prompt + "\n" + receiptInstructions,proRequestSchema,signal,(kind,message,payload)=>store.event(id,kind,message,payload),
              {runId:id,thread:null,requireSearch:true,publicDiscoverySearch:true,repairOutput:value=>repairProReceipt(value,(where,index)=>dropped.push({where,index}),true),observeOutput});
          }
        } catch (error) {
          if (!(error instanceof SearchLimitError)) throw error;
          const original = protectResearchValue(error.partial);
          const partial = proReceiptSchema.safeParse(repair(original));
          if (!partial.success) throw error;
          checkpoint.receipt = partial.data;
          checkpoint.receiptLimited = true;
          await observeOutput(original,createHash("sha256").update(JSON.stringify(original)).digest("hex"));
        }
        if (dropped.length) await store.event(id,"pro_partial_receipt","已保留可用回执字段",{dropped});
        checkpoint.done = 0;
        await store.db.query("UPDATE pro_batch_receipts SET companies=$3 WHERE run_id=$1 AND batch=$2",
          [id,checkpoint.batch,JSON.stringify(checkpoint.receipt.companies)]);
        await store.event(id,"pro_batch_receipt_parsed","结构化回执已解析，等待逐企核验",
          {batch:checkpoint.batch,companies:checkpoint.receipt.companies.length,droppedRows:dropped.length,limited:!!checkpoint.receiptLimited,discoveryMs:Date.now()-discoveryStarted});
        await save();
      }
      const receipt = checkpoint.receipt;
      const known = new Map(state.cards.map(card=>[card.id,card.dossier]));
      await stage(`Pro 原文核验与档案写回 · 第 ${checkpoint.batch} 批`);
      const verificationStarted = Date.now();
      const prefetch = createProPrefetch(read,signal,pages);
      let publishedFirstVerified = false;
      for (let index = checkpoint.done; index < receipt.companies.length; index++) {
        const item = receipt.companies[index];
        if (!timedOut(signal)) signal.throwIfAborted();
        const saving = persistCompany(store,id,input,item,prefetch.reader,pages,signal,known);
        prefetch.warm(receipt.companies.slice(index+1,index+3).flatMap(next=>upcomingSourceUrls(next,known)));
        const result = await saving;
        if (result) {
          item.company_id = result.companyId;
          await store.db.query("UPDATE pro_batch_receipts SET companies=$3, verification=verification || $4::jsonb WHERE run_id=$1 AND batch=$2",
            [id,checkpoint.batch,JSON.stringify(receipt.companies),JSON.stringify({[result.companyId]:result.audit})]);
          if (!publishedFirstVerified && !signal.aborted && receipt.companies.length > 1) {
            await updateProgress();
            publishedFirstVerified = true;
          }
        }
        if (!timedOut(signal)) {
          checkpoint.done++;
          await save();
        }
      }
      if (timedOut(signal)) {
        await store.event(id,"pro_receipt_waiting_for_review","时限到，已保存能核实的档案；未核完的回执留待续查",
          {batch:checkpoint.batch,verifiedRows:checkpoint.done,returned:receipt.companies.length});
        signal.throwIfAborted();
      }
      await store.event(id,"pro_batch_verified","本批原文核验完成",
        {batch:checkpoint.batch,companies:receipt.companies.length,verificationMs:Date.now()-verificationStarted});
      checkpoint.coverage = [...new Set([...checkpoint.coverage,...coverageSources([receipt.coverage]),...receipt.companies.flatMap(item=>
        [...item.sites,...item.facts,...structuredFields(item),...item.projects].map(entry=>origin(entry.sourceUrl)).concat(proChannelSources(item)).filter(Boolean))])];
      const seenDirections = new Set([...checkpoint.tried,...checkpoint.remaining.map(normalized)]);
      checkpoint.remaining.push(...receipt.nextDirections.filter(raw => {
        const value = normalized(raw);
        if (!value || seenDirections.has(value)) return false;
        seenDirections.add(value);
        return true;
      }).map(raw=>raw.slice(0,350)));
      // The receipt and original IDs survive interruption until the batch
      // commits, even if every company write has already finished.
      signal.throwIfAborted();
      let added: boolean | undefined;
      if (!checkpoint.receiptLimited && checkpoint.batchStartIds) {
        const before = new Set(checkpoint.batchStartIds);
        lastSavedCards = await fetchCards();
        added = lastSavedCards.some(card=>!before.has(card.id));
      }
      if ((await store.run(id))?.cancel_requested)
        throw new DOMException("用户取消", "AbortError");
      signal.throwIfAborted();
      if (checkpoint.receiptLimited) {
        stop = toolLimitReason;
      } else {
        checkpoint.completedBatches = (checkpoint.completedBatches ?? 0) + 1;
        if (added !== undefined) {
          checkpoint.noNewBatches = added ? 0 : (checkpoint.noNewBatches ?? 0) + 1;
          checkpoint.streakRunId = id;
        }
      }
      delete checkpoint.receipt;
      delete checkpoint.receiptLimited;
      delete checkpoint.batchStartIds;
      await save();
    }
  } catch (error) {
    stop = signal.aborted || (error instanceof DOMException && error.name === "AbortError") ? "任务中断或时间已到，保留研究进度" : error instanceof AgentPolicyError ?
      "研究调用受到平台限制，保留已交付档案" : "Pro 调查遇到执行错误，保留已交付档案";
    await store.event(id,"pro_error",stop,{type:error instanceof Error ? error.name : "Unknown"});
  }
  const {cards,confirmed} = await updateProgress();
  const stopped = await store.run(id);
  const status = stopped?.cancel_requested ? "cancelled" : timedOut(signal) && checkpoint.receipt ? "partial" : confirmed>=input.target ? "completed" :
    cards.length || checkpoint.completedBatches || stop === toolLimitReason ? "partial" : "failed";
  const activeSites = new Set(cards.flatMap(card=>(card.dossier.discoveryResult?.facilities ?? [])
    .filter(site=>site.status==="operating").map(site=>site.id)));
  const originals = coverageSources(checkpoint.coverage);
  await store.finish(id,status,`Pro 保存 ${cards.length} 家档案，在产运营法人达标 ${confirmed}/${input.target} 家，已证生产厂址 ${activeSites.size} 处` +
    (stop ? `。结束原因：${stop}` : "") +
    (originals.length ? `。研究回执列出 ${originals.length} 个公开来源，证据状态见客户档案` : ""));
}
