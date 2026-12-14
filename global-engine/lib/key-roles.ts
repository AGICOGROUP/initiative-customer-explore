import {identityKey,mentionsOperator,ownershipNames} from "./company-identity";
import { z } from "zod";
import { isNamedPerson } from "./contact-quality";
import {
  possibleHomepage,
  sharedInbox,

  hasDirect,
} from "./mining/attribution";
import type { Company } from "./types";

const s = z.string();
const citation = z.object({ url: s, quote: s });
export const rolesSchema = z.object({
  id: s,
  website: s,
  identities:z.array(citation.extend({kind:z.enum(["brand","group","registered","signing"]),value:s})),
  channels: z.array(
    citation.extend({
      kind: z.enum(["email", "phone"]),
      value: s,
      department: s,
    }),
  ),
  people: z.array(
    citation.extend({
      name: s,
      title: s,
      status: z.enum(["current", "uncertain", "former", "conflict"]),
      corroboration: citation,
      direct: z.array(
        citation.extend({ kind: z.enum(["email", "phone"]), value: s }),
      ),
    }),
  ),
});
type Receipt=z.infer<typeof rolesSchema>;
type Result=Omit<Receipt,"identities">&Partial<Pick<Receipt,"identities">>;
export type Page = { url: string; title: string; snippet: string };
export function pageKey(raw: string) {
  try {
    const u = new URL(raw);
    if (!/^https?:$/.test(u.protocol) || u.username || u.password) return "";
    u.hash = "";
    for(const k of [...u.searchParams.keys()])if(/^utm_/i.test(k))u.searchParams.delete(k);
    return u.href.replace(/\/$/, "");
  } catch {
    return "";
  }
}
const norm = (v: string) =>
  v
    .normalize("NFKD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]/gu, "");
const digits = (v: string) => v.replace(/\D/g, "");
const publicBox = (v: string) =>
  sharedInbox(v) ||
  /^(compras|sac|rh|marketing|suppliers|atendimento|imprensa|financeiro|faleconosco|gerencia|export|mail|reception|enquiries|inquiries|contacto|achats|secretaria|qualidade|vendas|ouvidoria|comunicacao|supply|dept|general|central|business|ventas|commercial|direction|management|recruitment)\b/i.test(
    v,
  );
// Only recover literal passages on the cited page. Do not stitch unrelated hits.
export function recoverRolePassages(company:Company,answer:Result,pages:Map<string,Page>){
  const clean=(s:string)=>s.normalize("NFC").replace(/\s+/g," ").trim();
  const literal=(s:string)=>clean(s).replace(/[.*+?^$()|[\]\\]/g,"\\$&");
  function recover(ref:{url:string;quote:string},name:string,value:string,role=false){
    const page=pages.get(pageKey(ref.url));
    if(!page||!name.trim()||!value.trim())return;
    const text=clean(page.title+" "+page.snippet);
    if(norm(ref.quote).includes(norm(name))&&norm(ref.quote).includes(norm(value))&&norm(text).includes(norm(ref.quote)))return;
    const namePattern=new RegExp("(?<![\\p{L}\\p{N}])"+literal(name)+"(?![\\p{L}\\p{N}])","giu");
    const target=role||value.includes("@")?literal(value):digits(value).split("").join("[ .()\\s-]*");
    if(!target||value.length>140)return;
    for(const hit of text.matchAll(namePattern)){
      const pos=hit.index, left=Math.max(0,pos-110);
      const window=text.slice(left,pos+hit[0].length+110);
      const match=new RegExp(target,"iu").exec(window);
      if(!match)continue;
      const start=Math.min(pos,left+match.index),end=Math.max(pos+hit[0].length,left+match.index+match[0].length);
      const core=text.slice(start,end);
      if(core.length>140||/[|;]\s*[^|;]+[|;]/.test(core))continue;
      const passage=text.slice(Math.max(0,start-72),end+72);
      if(!mentionsOperator(company,page.title+" "+passage))continue;
      ref.quote=passage;
      return;
    }
  }
  for(const p of answer.people){
    recover(p,p.name,p.title,true);
    recover(p.corroboration,p.name,p.title,true);
    for(const d of p.direct)recover(d,p.name,d.value);
  }
}
export function mergeRoles(
  input: Company,
  result: Result,
  pages: Map<string, Page>,
) {
  if (input.id !== result.id) throw Error("联系人回执企业编号不一致");
  const c = structuredClone(input),
    decisions: string[] = [];
  function source(label: string, url: string) {
    if (!c.sources.some((v) => v.url === url && v.label === label))
      c.sources.push({ label, url });
  }
  const site = pageKey(result.website);
  if (
    !c.website &&
    site &&
    ownershipNames(c).some(n=>possibleHomepage(n,site)) &&
    [...pages.values()].some(
      (p) => new URL(p.url).origin === new URL(site).origin,
    )
  ) {
    c.website = new URL(site).origin;
    source("企业官网", site);
  }
  function proof(ref: { url: string; quote: string }, person = "") {
    const p = pages.get(pageKey(ref.url));
    if (!p) return false;
    const q = norm(ref.quote);
    if (q.length < 6 || !norm(p.title + " " + p.snippet).includes(q))
      return false;
    if (person && !q.includes(norm(person))) return false;
    if(mentionsOperator(c,p.title+" "+ref.quote))return true;
    // A group website or shared brand alone does not establish an employer.
    return !!c.website && !!pageKey(c.website) && !c.sharedNames?.length &&
      !c.groupRelations?.length && new URL(c.website).hostname===new URL(p.url).hostname &&
      ownershipNames(c).some(n=>possibleHomepage(n,c.website));
  }
  for(const ref of result.identities||[]){
    const value=ref.value.trim();
    if(norm(value).length<2||value.length>200||!ref.quote.toLowerCase().includes(value.toLowerCase())||!proof(ref))continue;
    if(ref.kind==="signing"){
      c.signingNotes=[...new Set([...(c.signingNotes||[]),value])];
    }else if(ref.kind==="registered"){
      if(!mentionsOperator(c,ref.quote))continue;
      if(c.registeredName&&norm(c.registeredName)!==norm(value)){
        decisions.push("登记主体冲突，保留原记录");
        continue;
      }
      if(!c.registeredName&&identityKey(c.name)!==identityKey(value)){
        c.alternateNames=[...new Set([...(c.alternateNames||[]),c.name])];
        if(!c.brandNames?.length)c.brandNames=[c.name];
        c.name=value;
      }
      c.registeredName=value;
    }else{
      const field=ref.kind==="brand"?"brandNames":"groupRelations";
      const values=c[field]??=[];
      if(!values.some(v=>norm(v)===norm(value)))values.push(value);
    }
    source(({brand:"品牌线索",group:"集团关系",registered:"登记主体",signing:"签约注意"})[ref.kind]+" "+value,ref.url);
  }
  function valid(x: {
    kind: string;
    quote: string;
    value: string;
    url: string;
  }) {
    const v = x.value.trim();
    if (v.length > 254 || (x.kind === "phone" && v.length > 40)) return false;
    const raw = pages.get(pageKey(x.url))?.snippet || "";
    if (x.kind === "email") {
      const addresses = raw.match(/[\w.+%-]+@[\w.-]+\.[a-z]{2,}/gi) || [];
      if (!addresses.some((a) => a.toLowerCase() === v.toLowerCase()))
        return false;
    } else if (
      !new RegExp(
        "(?<![0-9])" + digits(v).split("").join("[ .()\\s-]*") + "(?![0-9])",
      ).test(raw)
    )
      return false;
    return x.kind === "email"
      ? /^[^\s*@]+@[^\s*@]+\.[a-z]{2,}$/i.test(v) &&
          !/xxx/i.test(v) &&
          x.quote.toLowerCase().includes(v.toLowerCase())
      : /^\+?[\d\s().-]+$/.test(v) &&
          digits(v).length >= 7 &&
          digits(v).length <= 15 &&
          digits(x.quote).includes(digits(v));
  }
  for (const a of result.channels) {
    if (!valid(a) || !proof(a)) {
      decisions.push("公司渠道缺归属或原文");
      continue;
    }
    const list = a.kind === "phone" ? c.phones : c.emails;
    if (!list.some((v) => norm(v) === norm(a.value))) list.push(a.value.trim());
    source("企业转接 " + a.department, a.url);
  }
  for (const r of result.people) {
    const name = r.name.trim();
    const primary = proof(r, name)
      ? r
      : [r.corroboration, ...r.direct].find((ref) => proof(ref, name));
    const title =
      primary && norm(primary.quote).includes(norm(r.title))
        ? r.title.trim()
        : "";
    const former = r.status === "former";
    const uncased = /^[\p{Lo}\p{M}]{2,20}(?: +[\p{Lo}\p{M}]{1,20}){1,5}$/u.test(
      name,
    );
    if (!(isNamedPerson(name) || uncased) || !primary) {
      decisions.push("人名、职位或主体缺原文依据");
      continue;
    }
    const second =
      !!title &&
      primary === r &&
      proof(r.corroboration, name) &&
      new URL(r.url).hostname.replace(/^www\./, "") !==
        new URL(r.corroboration.url).hostname.replace(/^www\./, "") &&
      norm(r.corroboration.quote).includes(norm(title));
    const official =
      c.website &&
      pageKey(c.website) &&
      new URL(c.website).hostname === new URL(primary.url).hostname;
    const conflict =
      r.status === "conflict" ||
      result.people.some(
        (v) => norm(v.name) === norm(name) && v.status === "conflict",
      );
    const verified =
      !!title && !conflict && r.status === "current" && (second || official);
    const role =
      (title || "职位未公开") +
      (former
        ? "（历史任职，渠道待核）"
        : verified
          ? ""
          : conflict
            ? "（任职冲突待核）"
            : "（任职待核）");
    let p = c.contacts.find(
      (v) =>
        norm(v.name) === norm(name) && v.title.includes("历史任职") === former,
    );
    if (!p) {
      p = { name, title: role, email: "", phone: "", source: primary.url };
      c.contacts.push(p);
    } else if (
      !p.title ||
      (verified && p.title.includes("待核")) ||
      (title && p.title.startsWith("职位未公开")) ||
      (conflict && !former)
    ) {
      p.title = role;
      p.source = primary.url;
    }
    source((former ? "历史任职 " : "公开线索 ") + name, primary.url);
    if (second) source("交叉核验 " + name, r.corroboration.url);
    decisions.push(name + " " + role);

    for (const d of r.direct) {
      if (
        !proof(d, name) ||
        !valid(d) ||
        d.quote.length > 300 ||
        (d.kind === "email"
          ? publicBox(d.value) ||
            c.emails.some((v) => v.toLowerCase() === d.value.toLowerCase())
          : c.phones.some((v) => digits(v) === digits(d.value)) ||
            /总机|switchboard|recepç|central telef|PABX/i.test(d.quote)) ||
        result.people.some(
          (other) =>
            norm(other.name) !== norm(name) &&
            (norm(d.quote).includes(norm(other.name)) ||
              other.direct.some(
                (a) => a.kind === d.kind && norm(a.value) === norm(d.value),
              )),
        )
      ) {
        decisions.push(name + " 直联绑定不足");
        continue;
      }
      if (
        !p[d.kind] &&
        !c.contacts.some(
          (other) =>
            norm(other.name) !== norm(name) &&
            norm(other[d.kind]) === norm(d.value),
        )
      ) {
        p[d.kind] = d.value.trim();
        source(
          (former
            ? "历史工作渠道 "
            : conflict
              ? "任职冲突待核渠道 "
              : "本人工作直联 ") + name,
          d.url,
        );
      }
    }
  }
  c.contacts.sort(
    (a, b) =>
      Number(a.title.includes("历史任职")) -
        Number(b.title.includes("历史任职")) ||
      Number(hasDirect(b)) - Number(hasDirect(a)) ||
      Number(a.title.includes("待核")) - Number(b.title.includes("待核")),
  );
  c.notes = c.notes.filter(
    (n) => n !== "转接：通过公司电话或公司邮箱联系对应负责人，非本人直联。",
  );
  if ((c.phones.length || c.emails.length) && !c.contacts.some(hasDirect)) {
    c.notes = [
      ...new Set([
        ...c.notes,
        "转接：通过公司电话或公司邮箱联系对应负责人，非本人直联。",
      ]),
    ];
  }
  return { company: c, decisions };
}
