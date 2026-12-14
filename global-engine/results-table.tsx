import {identityCells,identityLabels,type Identity} from "./lib/company-identity";
import { foldResultText, matchRanges } from "./lib/result-highlights";
import type { Company } from "./upstream/lib/types";
import { companyPortrait } from "./upstream/lib/portrait";
import { officialWebsite } from "./upstream/lib/site";

const empty = "—";
const sharedPhone = /^(?:总机转接|公司总机|总机|转接)\s*[:：]?\s*/;
const sharedEmail = /^(?:公共邮箱|公司邮箱)\s*[:：]?\s*/;
const companyContact = /^(?:公司总机|公司联系|公开联系方式)$/;

function channels(values: string[], label: RegExp, normalize: (s: string) => string) {
  return [...new Map(values.map(value => value.trim().replace(label, ""))
    .filter(Boolean).map(value => [normalize(value), value])).values()];
}

export function displayCompany<T extends Company>(company: T): T {
  const phoneKey = (s: string) => s.replace(/[^\d]/g, "") || s;
  const emailKey = (s: string) => s.toLowerCase();
  const phones = channels([...company.phones, ...company.contacts.filter(person =>
    sharedPhone.test(person.phone.trim()) || companyContact.test(person.name.trim())).map(person => person.phone)], sharedPhone, phoneKey);
  const emails = channels([...company.emails, ...company.contacts.filter(person =>
    sharedEmail.test(person.email.trim()) || companyContact.test(person.name.trim())).map(person => person.email)], sharedEmail, emailKey);
  const contacts = company.contacts.filter(person => person.name.trim() && !companyContact.test(person.name.trim())).map(person => ({
    ...person,
    phone: sharedPhone.test(person.phone.trim()) || phones.some(value => phoneKey(value) === phoneKey(person.phone)) ? "" : person.phone,
    email: sharedEmail.test(person.email.trim()) || emails.some(value => emailKey(value) === emailKey(person.email.trim())) ? "" : person.email,
  }));
  return { ...company, phones, emails, contacts };
}

type Filters = Partial<Record<"name"|"country"|"city"|"industry"|"q",string>>;
type ResultCompany = Company & Identity & {alternateNames?:string[]};
type Terms = readonly string[];
function marked(text:string, terms:Terms) {
  const ranges=matchRanges(text,terms);
  if (!ranges.length) return text;
  let end=0;
  const parts=ranges.flatMap(([start,stop])=>{
    const before=text.slice(end,start);
    end=stop;
    return [before,<mark className="result-hit" key={start}>{text.slice(start,stop)}</mark>];
  });
  return [...parts,text.slice(end)];
}

function Values({ values, terms }: { values: string[]; terms:Terms }) {
  return values.length ? <ul className="field-values">{values.map((value, i) =>
    <li key={i}>{marked(value,terms)}</li>)}</ul> : empty;
}

function Website({ value,terms }: { value: string; terms:Terms }) {
  const site = officialWebsite(value);
  try {
    const url = new URL(site);
    if (["http:", "https:"].includes(url.protocol) && !url.username && !url.password) {
      return <a href={url.href} target="_blank" rel="noopener noreferrer">{marked(site.replace(/^https?:\/\//i, ""),terms)}</a>;
    }
  } catch { /* A missing or malformed URL has no link. */ }
  return empty;
}

function locality(company: Company & { city?: string; region?: string; state?: string; province?: string }) {
  const fields = [...new Set([company.city, company.region, company.state, company.province].map(value => value?.trim()).filter(Boolean))];
  if (fields.length) return fields.join(" / ");

  const countryNames = new Set([company.country, company.countryCode]);
  if (/^[a-z]{2}$/i.test(company.countryCode)) {
    for (const locale of ["en", "fr", "pt", "zh"]) {
      countryNames.add(new Intl.DisplayNames(locale, { type: "region", fallback: "none" }).of(company.countryCode.toUpperCase()) ?? "");
    }
  }
  const parts = company.address.split(/[;；]/, 1)[0].split(/[,，]|\s+[-–—]\s+/);
  const places = parts.map(part => {
    const value = part.trim();
    const postalLocality = /(?:^|\s)\d{5}(?:-\d{3})?\s+(\p{L}[^\d]+)$/u.exec(value)
      ?? /(?:^|\s)\d{2}\s\d{3}\s+(\p{L}[^\d]+)$/u.exec(value);
    return (postalLocality?.[1] ?? value).trim().replace(/\s+\d{4,6}$/, "");
  })
    .filter(part => part.length > 1 && part.length <= 48 && !countryNames.has(part) && !/\d|https?:|@|[().:]|\b(?:rue|avenue|boulevard|street|road|route|estrada|rodovia|z\.i|km|usine|cimenterie|industrial zone)\b/i.test(part));
  return [...new Set(places)].slice(0, 2).join(" / ") || empty;
}

const headers = [...identityLabels, "官网", "行业", "城市 / 地区", "地址", "公司电话", "公司邮箱", "联系人姓名", "职位", "个人电话", "个人邮箱", "企业画像"];

type RunSource = { href: string; date: string };

function CompanyName({ company, source, open, onSelect, terms, queryTerms }: {
  company: ResultCompany;
  terms: Terms;
  queryTerms: Terms;
  source?: RunSource;
  open: boolean;
  onSelect?: (id: string) => void;
}) {
  const name=marked(identityCells(company)[0],terms);
  const title = source
    ? <a className="company-detail-toggle" href={source.href}>{name}</a>
    : <button type="button" className="company-detail-toggle" aria-expanded={open}
        onClick={() => onSelect?.(open ? "" : company.id)}>{name}</button>;
  if(!terms.length) return title;
  const aliases=[...new Set([company.name,...(company.alternateNames||[])])].filter(a=>!identityCells(company).includes(a)&&matchRanges(a,terms).length);
  const details=aliases.map(a=>({label:"别名",text:a}));
  if(queryTerms.length){
    const visible=[company.name,...identityCells(company),...aliases,company.industry,company.address,...company.sites,
      officialWebsite(company.website).replace(/^https?:\/\//i,""),...company.phones,...company.emails,
      ...company.contacts.flatMap(p=>[p.name,p.title,p.phone,p.email]),companyPortrait(company)];
    const hidden=[["国家",company.country],...company.notes.map(n=>["记录",n]),
      ...company.developments.map(d=>["动态",[d.title,d.publisher,d.date].join(" ")]),["网址",company.website]];
    for(const term of queryTerms){
      if(visible.some(v=>foldResultText(v).includes(term))) continue;
      for(const [label,text] of hidden){
        const hit=matchRanges(text,[term])[0];
        if(!hit) continue;
        const start=Math.max(0,hit[0]-24), end=Math.min(text.length,hit[1]+36);
        const snippet=(start?"…":"")+text.slice(start,end)+(end<text.length?"…":"");
        details.push({label,text:snippet});
        visible.push(snippet);
        break;
      }
    }
  }
  return <>{title}{details.map(({label,text},i)=><span className="match-context" key={i}>{label} · {marked(text,terms)}</span>)}</>;
}

export function GroupedResults({ rows, selectedId, onSelect, sourceFor, query="", filters={} }: {
  rows: ResultCompany[];
  query?:string;
  filters?:Filters;
  selectedId?: string;
  onSelect?: (id: string) => void;
  sourceFor?: (id: string) => RunSource | undefined;
}) {
  const general=Array.from(new Set(query.trim().split(/\s+/).filter(Boolean).map(foldResultText)));
  if(filters.q?.trim()) general.push(foldResultText(filters.q.trim()));
  const field=(value?:string)=>value?.trim()?[...general,foldResultText(value.trim())]:general;
  const names=field(filters.name), places=field(filters.city), industries=field(filters.industry), countries=field(filters.country);
  const companies = rows.map(displayCompany);
  const labels = headers;
  const origin=(company:ResultCompany,source?:RunSource)=>source && (
    <span className="match-context">{marked(company.country||empty,countries)} · <a href={source.href} title="查看来源任务">{source.date} ↗</a></span>
  );
  return <div className="grouped-results">
    <div className="grouped-scroll" tabIndex={0} role="region" aria-label="按公司分组的调查结果">
      <table className="grouped-table" aria-label="企业与联系人">
        <colgroup>{labels.map(label => <col key={label} />)}</colgroup>
        <thead><tr>{labels.map(label => <th key={label} scope="col">{label}</th>)}</tr></thead>
        {companies.map(company => {
          const people = company.contacts.length ? company.contacts : [null];
          const open = company.id === selectedId;
          const source = sourceFor?.(company.id);
          return <tbody key={company.id} data-company-id={company.id} data-selected={open}>
            {people.map((person, index) => <tr key={index}>
              {index === 0 && <>
                <th scope="rowgroup" rowSpan={people.length}><CompanyName company={company} source={source} open={open} onSelect={onSelect} terms={names} queryTerms={general} />{origin(company,source)}</th>
                {identityCells(company).slice(1).map((v,i)=><td key={identityLabels[i+1]} rowSpan={people.length}>{marked(v||empty,names)}</td>)}
                <td rowSpan={people.length}><Website terms={general} value={company.website} /></td>
                <td rowSpan={people.length}>{marked(company.industry || empty,industries)}</td>
                <td rowSpan={people.length}>{marked(locality(company),places)}</td>
                <td rowSpan={people.length}><Values terms={places} values={[company.address, ...company.sites].filter(Boolean)} /></td>
                <td rowSpan={people.length}><Values terms={general} values={company.phones} /></td>
                <td rowSpan={people.length}><Values terms={general} values={company.emails} /></td>
              </>}
              <td>{marked(person?.name || "暂无具名联系人",general)}</td>
              <td>{marked(person?.title || empty,general)}</td>
              <td>{marked(person?.phone || empty,general)}{person && !person.phone && !person.email && (company.phones.length || company.emails.length) ? <small> 公司转接</small> : null}</td>
              <td>{marked(person?.email || empty,general)}</td>
              {index === 0 && <td className="portrait-summary" rowSpan={people.length}>{marked(companyPortrait(company),general)}</td>}
            </tr>)}
          </tbody>;
        })}
      </table>
    </div>

    <div className="grouped-cards md:hidden">
      {companies.map(company => {
        const open = company.id === selectedId;
        const source = sourceFor?.(company.id);
        return <article className="grouped-card" key={company.id}>
          <h3><CompanyName company={company} source={source} open={open} onSelect={onSelect} terms={names} queryTerms={general} />{origin(company,source)}</h3>
          <dl>
            {identityCells(company).slice(1).flatMap((v,i)=>[<dt key={"id"+i}>{identityLabels[i+1]}</dt>,<dd key={"v"+i}>{marked(v||empty,names)}</dd>])}
            <dt>官网</dt><dd><Website terms={general} value={company.website} /></dd>
            <dt>行业</dt><dd>{marked(company.industry || empty,industries)}</dd>
            <dt>城市 / 地区</dt><dd>{marked(locality(company),places)}</dd>
            <dt>地址</dt><dd><Values terms={places} values={[company.address, ...company.sites].filter(Boolean)} /></dd>
            <dt>公司电话</dt><dd><Values terms={general} values={company.phones} /></dd>
            <dt>公司邮箱</dt><dd><Values terms={general} values={company.emails} /></dd>
          </dl>
          {company.contacts.length ? <ul className="card-people">
            {company.contacts.map((person, i) => <li key={i}>
              <dl><dt>联系人姓名</dt><dd>{marked(person.name,general)}</dd><dt>职位</dt><dd>{marked(person.title || empty,general)}</dd>
                <dt>个人电话</dt><dd>{marked(person.phone || empty,general)}</dd><dt>个人邮箱</dt><dd>{marked(person.email || empty,general)}</dd></dl>
            </li>)}
          </ul> : <p className="no-people">暂无具名联系人</p>}
          <dl className="card-portrait"><dt>企业画像</dt><dd className="portrait-summary">{marked(companyPortrait(company),general)}</dd></dl>
        </article>;
      })}
    </div>
  </div>;
}
