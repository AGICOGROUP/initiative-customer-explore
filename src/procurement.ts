import type { Dossier, ProjectSignal } from "./domain";

const normalize = (text: string) => text.normalize("NFKD").replace(/\p{M}/gu, "")
  .toLowerCase().replace(/ı/g, "i").replace(/\s+/g, " ").trim();
const key = (text: string) => normalize(text).replace(/[^\p{L}\p{N}]+/gu, " ").trim();
const escape = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const includes = (piece: string, text: string) =>
  !!piece && new RegExp(`(?<![\\p{L}\\p{N}])${escape(piece)}(?![\\p{L}\\p{N}])`, "u").test(text);
const phases: Record<ProjectSignal["stage"], RegExp> = {
  open: /request for (?:quotation|proposals|bids)|invitation to (?:bid|tender|quote)|invites? .{0,35}(?:bids|quotations)|teklif .{0,16}(?:alin|davet|verme)|ihale ilan|solicitud de cotizacion|solicitacao de cotacoes|recebimento de propostas|edital de (?:licitacao|pregao)|licitacao para (?:a )?aquisicao|appel d.offres|报价邀请|征集报价|询价公告|招标公告/u,
  investment: /\b(?:investment|budget|investimento|inversion|expansion|aquisicao|ampliacao|compra de equipamento|expansao|purchase|procurement|yatirim(?:i|lar[ia])?|butce|alimi|kapasite artisi|kurulacak|plans? to (?:build|install))\b|(?:新建|扩建|设备预算|采购计划)/u,
  permit: /\b(?:permit|licence|license|assessment|ced|ruhsat|izin|licenca|licenciamento)\b|环评|许可/u,
  installed: /commissioned|installed|commenced commercial operations|delivery completed|in operation|\b(?:montou|montad[ao]s?|instalou|entrou em operacao)\b|kurulum(?:unu|u) .{0,24}tamam|devreye alin|faaliyete gec|montaji tamam|isletmeye alin|monte edildi|已装机|已投产|已交付/u,
  awarded: /contract awarded|signed (?:a|the) contract|contract signed|contrato (?:assinado|firmado)|objeto adjudicado|adjudicacao|ihale sonucu|sozlesme imzalan|已授标|已签/u,
  cancelled: /cancelled|canceled|abandoned|cancelad[oa]|revogad[oa]|indeferid[oa]|iptal|vazgec|sonlandiril|取消|终止/u,
  rental: /\brent(?:al|ed)?\b|leased|locacao|aluguel|kiralan|kiralik|租赁|租用/u,
  transfer: /relocat|reassign|transferred|nakled|tasindi|yer degistir|调拨|搬迁/u,
  closed: /bidding closed|window closed|expired|prazo encerrado|recebimento encerrado|sessao encerrada|sure dol|teklif .{0,20}sona er|kapatilmasina|已截止|到期/u,
};
const closure = new Set<ProjectSignal["stage"]>(["installed", "awarded", "cancelled", "rental", "transfer", "closed"]);
const rejected = /\b(?:not approved|not proceeding|will not proceed|approval (?:denied|rejected)|(?:project|investment) (?:was |is )?cancelled|canceled|abandoned|cancelad[oa]|revogad[oa]|indeferid[oa]|iptal|vazgec|sonlandiril|reddedil|onaylanmadi)\b|未获批准|不再实施|已取消|已终止/u;
const monthNames = [
  ["january", "ocak", "enero", "janeiro", "janvier"], ["february", "subat", "febrero", "fevereiro", "fevrier"],
  ["march", "mart", "marzo", "marco", "mars"], ["april", "nisan", "abril", "avril"],
  ["may", "mayis", "mayo", "maio", "mai"], ["june", "haziran", "junio", "junho", "juin"],
  ["july", "temmuz", "julio", "julho", "juillet"], ["august", "agustos", "agosto", "aout"],
  ["september", "eylul", "septiembre", "setembro", "septembre"], ["october", "ekim", "octubre", "outubro", "octobre"],
  ["november", "kasim", "noviembre", "novembro", "novembre"], ["december", "aralik", "diciembre", "dezembro", "decembre"],
];

function dated(date: string, text: string) {
  if (!/^\d{4}(?:-\d{2}(?:-\d{2})?)?$/.test(date)) return false;
  const [year, month, day] = date.split("-");
  const parsed = new Date(date);
  if (!Number.isFinite(+parsed) || !parsed.toISOString().startsWith(date)) return false;
  if (includes(date, text)) return true;
  if (!month) return false;
  const names = monthNames[Number(month) - 1];
  const simpleDay = day && String(Number(day));
  const formats = day
    ? [`${day}.${month}.${year}`, `${day}/${month}/${year}`, `${day}-${month}-${year}`, `${simpleDay}/${Number(month)}/${year}`, `${simpleDay}/${month}/${year}`, `${day}/${Number(month)}/${year}`,
        ...names.flatMap((name) => [`${simpleDay} ${name} ${year}`, `${name} ${simpleDay}, ${year}`,
          `${name} ${simpleDay} ${year}`, `${simpleDay} de ${name} de ${year}`])]
    : names.map((name) => `${name} ${year}`);
  return formats.some((value) => includes(value, text));
}

const labels = {
  open: "已核实开放询价", investment: "具体投资或选型动作", permit: "具体项目许可或环评",
  installed: "已装机或投产", awarded: "已签约或授标", cancelled: "事项已终止",
  rental: "租赁", transfer: "自用调拨或迁移", closed: "窗口已关闭",
};

function authoritySource(raw: string) {
  if (!URL.canParse(raw)) return "";
  const url = new URL(raw);
  if (url.protocol !== "https:" || url.username || url.password || url.port) return "";
  const host = url.hostname.replace(/^www\./, "");
  if (host === "ecmpcb.in" && /^\/cms_authorization\/download\/[a-z\d_=-]+$/i.test(url.pathname)) return "mpcb-order";
  if (host === "ecmpcb.in" && /^\/cms(?:\/(?:[a-z_]+|\d+))?\/?$/i.test(url.pathname)) return "mpcb-register";
  if (host === "nsearchives.nseindia.com" && /^\/corporate\/[^/]+\.pdf$/i.test(url.pathname)) return "nse";
  if (host === "diario.imprensaoficial.al.gov.br" && /^\/apinova\/api\/editions\/(?:viewPdf|downloadPdf)\/\d+$/i.test(url.pathname)) return "alagoas-gazette";
  return "";
}

export function completeAuthorityDocument(source: string) {
  if (authoritySource(source) !== "mpcb-order") return source;
  const url = new URL(source);
  return /^#page=\d+$/i.test(url.hash) ? source.slice(0, -url.hash.length) : source;
}

const localized = (value: string) => key(value).replace(/\brmc\b|\bready mix for concrete\b|\bready mix concrete\b/g, "rmc");
const plainLabel = (value: string) => value.replace(/[（(][^）)]*[\p{Script=Han}][^）)]*[）)]\s*$/u, "").trim();
const consentRef = /\b(?:mpcb-consent(?:_amm?endment)?-\d+|ce\/\d+|uan\s*no\.?\s*\d+)\b/iu;
const operation = /\b(?:consent to operat\w*|consent to renewal|renewal of consent)\b/u;

function alagoasApplication(item: ProjectSignal, text: string, owns: (text: string) => boolean,
  today: string): ProjectSignal | undefined {
  if (item.stage !== "permit" || !item.projectId || !/^\d{5,10}$/u.test(item.projectId) ||
      !item.sourceDate || item.sourceDate > today) return;
  for (const page of text.split(/\r?\n/u)) {
    const body = normalize(page);
    const header = body.slice(0, 420);
    if (!/\bdiario of?icial estado de alagoas\b/u.test(header) ||
        !dated(item.sourceDate, header)) continue;
    const target = new RegExp(String.raw`\bprotocolo\s+${item.projectId}\b`, "u").exec(body);
    if (!target) continue;
    const entry = body.slice(0, target.index).split(/\bprotocolo\s+\d+\b/u).at(-1)!.slice(-2400);
    if (!owns(entry) || !includes(key(item.quote), key(entry)) ||
        ![item.location, item.equipment].every((part) => includes(key(part), key(entry))) ||
        !/\brequereu\b.{0,400}\blicenca de instalacao\b/u.test(entry)) continue;
    const regularization = /\bregularizacao da licenca de instalacao\b/u.test(entry);
    return { ...item, eventDate: "", deadline: "", buyer: "", responseRoute: undefined,
      evidenceStatus: regularization ? "installation_regularization" : "installation_application",
      verificationNote: regularization ? "公报刊载安装许可补办申请，设备产权及实际投产待核" :
        "公报刊载前置或安装许可申请，获批、设备买方和采购窗口待核" };
  }
}

function documentedResponseRoute(quote: string) {
  // Require an instruction to send a bid, then an actual destination.
  // A contact footer, press address or a generic invitation is insufficient.
  const response = /(?:\b(?:submit|send|deliver|upload) (?:your |the |all )?(?:bids?|proposals?|quotations?|offers?)\b|\b(?:teklifler|tekliflerinizi)\b|\b(?:enviar|presentar) (?:las )?(?:ofertas|cotizaciones)\b|\b(?:enviar|encaminhar|apresentar|submeter) (?:as )?(?:propostas|cotacoes|lances)\b|(?:提交|发送|递交)(?:报价|投标|响应))/iu;
  const destination = /https?:\/\/[^\s<>()]+|[\w.+-]+@[\w.-]+\.[a-z]{2,}|\b(?:via|through|on|to|pelo|pela|uzerinden)\s+(?:the\s+)?(?:GeM|EKAP|eProcure|CPPP|SEACE|Comprasnet|Compras\.gov\.br|PNCP)\b/iu;
  const text = quote.replace(/\s+/gu, " ");
  const action = response.exec(text.normalize("NFD").replace(/\p{M}/gu, ""));
  if (!action) return "";
  const range = text.slice(action.index, action.index + 210).split(/[;!?。；]|\.\s/u)[0];
  return destination.test(range) ? range.trim() : "";
}

function mpcbOrder(item: ProjectSignal, body: string, owns: (text: string) => boolean,
  today: string): ProjectSignal | undefined {
  // The order recipient and the site must come from the same address block,
  // before the subject. Match the approval date only in the labeled header.
  const head = /^.{0,1400}?\bmaharashtra pollution control board\b.{0,1200}?\bdate\s*:\s*([\d./-]+)\s+to\s*,?\s*(.{1,700}?)\bsub\s*:\s*(.{1,500}?)(?=\bref\s*:|\bgrant of\b)/u.exec(body);
  if (!head) return;
  const address = key(plainLabel(item.location));
  const recipientAndAddress = key(head[2]);
  if (!includes(address, recipientAndAddress)) return;
  const recipient = recipientAndAddress.slice(0, recipientAndAddress.indexOf(address));
  if (!owns(recipient)) return;
  const quote = key(item.quote);
  if (!includes(quote, key(body))) return;
  const equipment = plainLabel(item.equipment).split(/[，；]|\s+(?=\p{Script=Han})/u)[0];
  const equipmentKey = localized(equipment);
  if (!includes(equipmentKey, localized(body)) &&
      !(equipmentKey === "rmc plant" && /\bchange in quantity of product\b/u.test(head[3]) &&
        /\bas per existing consent amended\b.{0,260}\brmc\b/u.test(localized(body)))) return;
  const establishment = /\bconsent to establish\b/u.test(head[3]);
  const operate = operation.test(head[3]) || /^amendment\b/u.test(head[3]) && operation.test(body.slice(head.index, head.index + head[0].length + 900));
  // MPCB uses a generic statutory paragraph mentioning Operate on some
  // Establish orders. Require the operative condition when both appear.
  const awaitsOperate = /\bshall (?:obtain consent to operate\b.{0,140}\bbefore actual commencement\b|not take any effective steps for taking commercial production until obtain consent to operate\b)/u.test(body);
  if (!(establishment ? !operate || awaitsOperate : operate)) return;
  const eventDate = item.eventDate <= today && dated(item.eventDate, head[1]) ? item.eventDate : "";
  if (!eventDate) return;
  if (item.projectId && !includes(key(item.projectId), key(body))) return;
  return {
    ...item, equipment, eventDate, deadline: "", sourceDate: "", sourceDateQuote: "", buyer: "",
    evidenceStatus: establishment ? "establishment_consent" : "operation_consent",
    verificationNote: establishment
      ? "已核建设许可或其修订，设备采购、签约及投产状态仍需另证"
      : "已核运营许可或续期，实际投产与新增设备采购仍需另证",
  };
}

function mpcbRegister(item: ProjectSignal, body: string, owns: (text: string) => boolean,
  today: string): ProjectSignal | undefined {
  if (!/\buan no\.?\s+application type\s+application date\s+grantdate\s*\/\s*refuseddate\b/u.test(body)) return;
  const fields = item.quote.split("|").map((value) => value.trim());
  if (fields.length !== 6 || !consentRef.test(fields[0]) || key(fields[0]) !== key(item.projectId || "")) return;
  const id = normalize(fields[0]);
  const at = body.indexOf(id);
  if (at < 0) return;
  const row = body.slice(at, at + 1100).split(/(?<=.)\bmpcb-consent(?:_amm?endment)?-\d+\b/iu)[0];
  const status = normalize(fields[1]);
  const operationOnly = /^(?:operate|renewal|renew)$/u.test(status);
  if (status !== "establish" && !operationOnly) return;
  const [filed, issued, equipment, recipient] = fields.slice(2);
  const anchor = key(plainLabel(item.location).split(",")[0]);
  if (/\b(?:refused|rejected)\b/u.test(row) ||
      !owns(normalize(recipient)) || !includes(anchor, key(equipment)) ||
      !includes(key(item.equipment), key(equipment)) || !includes(key(recipient), key(row)) ||
      !includes(key([status, filed, issued, equipment].join(" ")), key(row)) ||
      item.eventDate > today || !dated(item.eventDate, normalize(issued))) return;
  return { ...item, location: plainLabel(item.location).split(",")[0].trim(), buyer: "",
    sourceDate: "", sourceDateQuote: "", deadline: "",
    evidenceStatus: operationOnly ? "operation_consent" : "establishment_consent",
    verificationNote: operationOnly ? "运营类许可见同一登记行，实际投产待核" : "建设类许可见同一登记行，授予条件及设备采购待核" };
}

function nseCommissioning(item: ProjectSignal, body: string, quote: string,
  owns: (text: string) => boolean): boolean {
  if (item.stage !== "installed" || !body.includes(quote)) return false;
  const filing = /national stock exchange of india limited.{0,900}\b(?:regulation 30|sebi listing regulations)\b/u.test(body.slice(0, 2800));
  if (!filing) return false;
  const issuer = /for\s*(?:&|and)\s*on behalf of\s+(.{5,180}?)(?=\bcompany secretary\b|$)/u.exec(body.slice(-1000));
  const entity = /\bwe wish to inform you that,.{0,190}?\b([^.!?]{5,100}?)\s*\(["'“]the company["'”]\)/u.exec(body.slice(0, 2400));
  // Require both the self-identification and signing entity. The pronoun
  // and operating statement must be in the same issuer's own announcement.
  if (!issuer || !owns(issuer[1]) || !entity || !owns(entity[1])) return false;
  const statement = /\bthe company has (commenced commercial operations at [^.!?]{8,340})/u.exec(body);
  return !!statement && (quote.includes(statement[1]) || statement[1].includes(quote.replace(/\.$/u, ""))) &&
    [item.location, item.equipment].map(normalize).every((anchor) => includes(anchor, statement[1]));
}

export function verifyProjectSignals(
  dossier: Pick<Dossier, "name" | "aliases" | "match" | "projectSignals" |
    "unverifiedProjectSignals" | "purchaseAssessment"> & { website?: string },
  pages: ReadonlyMap<string, { text: string; title?: string; url?: string }>,
  today = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Shanghai" }).format(new Date()),
) {
  if (!dossier.projectSignals) return [];
  const offered = dossier.projectSignals;
  const verified: ProjectSignal[] = [];
  const pending: ProjectSignal[] = [];
  for (const proposed of offered) {
    // These fields are assigned by the verifier, including on resumed runs.
    const item = { ...proposed, evidenceStatus: undefined, verificationNote: undefined, responseRoute: undefined };
    const quote = normalize(item.quote);
    const authority = authoritySource(item.sourceUrl);
    const whole = item.stage === "permit" ? completeAuthorityDocument(item.sourceUrl) : item.sourceUrl;
    const fullDocument = pages.get(whole);
    const original = fullDocument ?? pages.get(item.sourceUrl);
    const retainedAuthority = !original?.url || authoritySource(original.url) === authority;
    const body = normalize(original?.text || "");
    const caption = normalize(original?.title || "");
    const entityQuote = normalize(item.entityQuote || "");
    const dateQuote = normalize(item.sourceDateQuote || "");
    const listedDisclosure = /^https:\/\/(?:www\.)?kap\.org\.tr\/tr\/(?:(?:bildirim|api\/bildirimpdf)\/\d+|api\/file\/download\/[a-f0-9]{32})(?:$|[?#])/i.test(item.sourceUrl);
    const kapDate = (value: string) => listedDisclosure ? value.replace(
      /\brapor t\s*arihi\s*:\s*(\d[\d.\s]{4,18}\d)(?!\d)/u,
      (_, date) => "rapor tarihi: " + date.replace(/\s/gu, "")) : value;
    const filingHeader = listedDisclosure && entityQuote &&
      new RegExp(`${escape(entityQuote)}.{0,290}(?:gonderim tarihi|yayinlanma tarihi|rapor tarihi)`, "u").test(kapDate(body.slice(0, 520)));
    const sourceDate = item.sourceDate && item.sourceDate <= today &&
      dateQuote && dated(item.sourceDate, kapDate(dateQuote)) &&
      (caption.includes(dateQuote) ||
        (/tarih|published|publication|publicad[oa]|publicacao|data do edital|发布|公告|date/u.test(kapDate(dateQuote)) &&
          (listedDisclosure ? body.slice(0, 520) : body).includes(dateQuote)))
      ? item.sourceDate : "";
    const eventDate = item.eventDate <= today && dated(item.eventDate, quote) ? item.eventDate : "";
    const owns = (text: string) =>
      [dossier.name, ...dossier.aliases].some((name) => includes(key(name), key(text)));
    if (authority === "alagoas-gazette" && item.stage === "permit") {
      const result = retainedAuthority && original && alagoasApplication(item, original.text, owns, today);
      if (result) verified.push(result);
      else pending.push({ ...item, verificationNote: original
        ? "未能在同一公报页和协议条目核对刊载日期、主体、厂址及设备"
        : "官方公报原件暂时不可读，仍需沿协议号核对" });
      continue;
    }
    if (authority.startsWith("mpcb-")) {
      if (item.stage !== "permit") {
        pending.push({ ...item, verificationNote: "该出处是许可原件或台账，采购、安装或实际投产需要独立证据" });
        continue;
      }
      const result = retainedAuthority && (authority === "mpcb-order"
        ? mpcbOrder(fullDocument ? { ...item, sourceUrl: whole } : item, body, owns, today)
        : mpcbRegister(item, body, owns, today));
      if (result) {
        const duplicate = verified.findIndex((previous) => previous.sourceUrl === result.sourceUrl &&
          previous.evidenceStatus === result.evidenceStatus && previous.scope === result.scope &&
          key(previous.location) === key(result.location) && localized(previous.equipment) === localized(result.equipment));
        if (duplicate < 0) verified.push(result);
        else if (result.quote.length > verified[duplicate].quote.length) verified[duplicate] = result;
      }
      else pending.push({ ...item, verificationNote: original
        ? "许可类型、归属、同一厂址、日期或摘录未能按原件核对"
        : "许可原文未读到，仍需沿许可编号查官方原件" });
      continue;
    }
    const website = dossier.website && URL.canParse(dossier.website) ? new URL(dossier.website) : undefined;
    const source = URL.canParse(item.sourceUrl) ? new URL(item.sourceUrl) : undefined;
    const ownSite = website && source &&
      website.hostname.replace(/^www\./, "") === source.hostname.replace(/^www\./, "");
    const inHeading = entityQuote && owns(entityQuote) && (filingHeader || (ownSite && caption.includes(entityQuote)));
    const anchors = [item.location, item.equipment].map(normalize);
    const reference = normalize(item.projectId || item.project);
    const disproved = !closure.has(item.stage) && quote.split(/[!?;。；]|\.\s+(?=[\p{L}\p{N}])/u)
      .some((clause) => rejected.test(clause) &&
        (includes(reference, clause) || anchors.every((anchor) => includes(anchor, clause))));
    const issuerOperation = retainedAuthority && authority === "nse" && nseCommissioning(item, body, quote, owns);
    if (
      original && quote && body.includes(quote) &&
      (owns(quote) || inHeading || issuerOperation) &&
      anchors.every((anchor) => includes(anchor, quote)) &&
      phases[item.stage].test(quote) && !disproved &&
      (eventDate || sourceDate || closure.has(item.stage))
    ) verified.push({
      ...item,
      eventDate,
      deadline: dated(item.deadline, quote) ? item.deadline : "",
      responseRoute: item.stage === "open" ? documentedResponseRoute(item.quote) || undefined : undefined,
      sourceDate,
      sourceDateQuote: sourceDate ? item.sourceDateQuote : "",
      evidenceStatus: item.stage === "permit" && /\b(?:licenca de operacao|licenciamento de operacao|renovacao da licenca de operacao)\b/u.test(quote) && !/\b(?:licenca de instalacao|nova unidade|ampliacao|acrescimo)\b/u.test(quote) ? "operation_consent" : undefined,
      verificationNote: issuerOperation ? "发行人披露该站实际投产，设备产权及采购计划仍需另证" : undefined,
      buyer: includes(normalize(item.buyer), quote) ? item.buyer : "",
      project: includes(normalize(item.project), quote) ? item.project : "",
      projectId: item.projectId && includes(normalize(item.projectId), quote) ? item.projectId : "",
    });
    else pending.push({ ...item, verificationNote: original
      ? "公司、厂址、设备动作、日期或摘录未能对应原文"
      : "未读到可核对的原文" });
  }
  dossier.projectSignals = verified;
  dossier.unverifiedProjectSignals = pending;

  const current = new Map<string, ProjectSignal>();
  for (const item of verified) {
    const scope = [item.scope, key(item.equipment)];
    // The register issues different permit numbers for successive stages.
    // Correlate only one exact operator's register description, site and capacity.
    const project = item.evidenceStatus && authoritySource(item.sourceUrl) === "mpcb-register"
      ? ["mpcb-station", key(item.quote.split("|")[4] || "")]
      : item.projectId ? ["id", key(item.projectId)] :
      item.project ? ["name", key(item.project)] : ["source", item.sourceUrl, item.quote];
    const group = JSON.stringify([key(item.location), scope, ...project]);
    const previous = current.get(group);
    const undatedClosure = closure.has(item.stage) && !item.eventDate;
    const previousUndatedClosure = previous && closure.has(previous.stage) && !previous.eventDate;
    const time = item.eventDate || item.sourceDate || "";
    const previousTime = previous?.eventDate || previous?.sourceDate || "";
    if (!previous ||
        (!previousUndatedClosure && (undatedClosure || time > previousTime ||
          (closure.has(item.stage) && time >= previousTime)))) {
      current.set(group, item);
    }
  }
  const score = (item: ProjectSignal) => {
    const age = (Date.parse(today) - Date.parse(item.eventDate || item.sourceDate || "")) / 86400000;
    if (item.evidenceStatus === "operation_consent" || item.evidenceStatus === "installation_regularization") return 3;
    if (closure.has(item.stage))
      return ["cancelled", "closed"].includes(item.stage) ? 1 : item.stage === "installed" ? 3 : 2;
    if (item.stage === "open") {
      const quote = normalize(item.quote);
      const buyer = normalize(item.buyer);
      const invitation = phases.open.exec(quote);
      // Keep the buyer in the invitation clause. An incidental name in the
      // same document does not identify the organization accepting quotations.
      const before = invitation && quote.slice(0, invitation.index).split(/[.!?;。；]/u).at(-1);
      const after = invitation && quote.slice(invitation.index + invitation[0].length)
        .split(/[.!?;。；]/u)[0];
      const issuerAfter = /\b(?:issued by|buyer\s*:|contracting authority\s*:)\s*(.{1,85})/u.exec(after ?? "")?.[1];
      const buyerInInvitation = includes(buyer, before?.slice(-90) ?? "") ||
        includes(buyer, issuerAfter ?? "");
      const knownDeadline = /^\d{4}-\d{2}-\d{2}$/.test(item.deadline) &&
        dated(item.deadline, quote) &&
        /deadline|prazo|\bate\b|\buntil\b|son (?:teklif|basvuru|tarih)|teklif verme|fecha limite|截止/u.test(quote);
      return knownDeadline && item.deadline > today &&
        buyerInInvitation && Boolean(item.responseRoute) &&
        !/iptal|cancelled|closed|cancelad[oa]|revogad[oa]|prazo encerrado|终止|取消|已截止/u.test(quote)
        ? 9 : knownDeadline && item.deadline < today ? 2 : age <= 732 ? 6 : 4;
    }
    if (age > 732) return 4;
    if (!item.eventDate) return 5;
    if (item.stage === "investment") return age <= 366 ? 7 : 6;
    return age <= 366 ? 6 : 5;
  };
  const ranked = [...current.values()].map((focus) => ({ focus, score: score(focus) }))
    .sort((a, b) => b.score - a.score || b.focus.eventDate.localeCompare(a.focus.eventDate));
  const best = ranked[0];
  const points = best?.score ?? null;
  const excluded = dossier.match === "excluded" ||
    (ranked.length > 0 && ranked.every(({ focus }) => ["cancelled", "closed"].includes(focus.stage)));
  const category = excluded ? "excluded" : points === 9 ? "open" :
    points !== null && points >= 5 ? "project" : "observation";
  let explanation = "未核到具体项目级采购信号";
  if (best) {
    const { focus } = best;
    const state = focus.evidenceStatus === "operation_consent" ? "运营许可或续期" :
      focus.evidenceStatus === "establishment_consent" ? "建设许可或修订" :
      focus.evidenceStatus === "installation_application" ? "安装许可申请" :
      focus.evidenceStatus === "installation_regularization" ? "安装许可补办申请" :
      focus.stage !== "open" || points === 9 ? labels[focus.stage] :
      points === 2 ? "询价窗口已过期" : "有询价线索，买方、截止期或响应入口待核";
    const time = focus.eventDate || (focus.sourceDate ? `发布 ${focus.sourceDate} · 事件日期待核` : "事件日期待核");
    explanation = `${time} · ${focus.location} · ${focus.equipment} · ${state}`;
  }
  dossier.purchaseAssessment = { category, score: dossier.match === "excluded" ? null : points,
    focus: best?.focus ?? null, explanation };
  return [...current.values()];
}

export function isSameProjectEvidence(text: string, item: ProjectSignal) {
  const quote = normalize(text);
  const reference = normalize(item.projectId || item.project);
  return quote === normalize(item.quote) ||
    (reference && [reference, item.location, item.equipment]
      .every((part) => includes(normalize(part), quote)));
}
