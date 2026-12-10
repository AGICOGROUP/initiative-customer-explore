import json
import math
import re
import sys
import unicodedata
from hashlib import sha256
from datetime import date, timedelta
from pathlib import Path
from tempfile import NamedTemporaryFile
from urllib.parse import urlsplit

from openpyxl import Workbook, load_workbook
from openpyxl.styles import Alignment, Font, PatternFill
from openpyxl.utils import get_column_letter
from openpyxl.worksheet.hyperlink import Hyperlink


HEADERS = ["ID", "企业 / 法定名", "线索类型", "省份 / 区域", "采购可能性 0–9", "企业初评",
           "结论与资料完整性", "设备需求依据", "企业背景", "活跃状态与日期", "项目地点", "官网", "公司地址",
           "关键联系人 1 姓名", "关键联系人 1 职位", "关键联系人 1 公开工作邮箱", "关键联系人 1 公开工作电话",
           "关键联系人 2 姓名", "关键联系人 2 职位", "关键联系人 2 公开工作邮箱", "关键联系人 2 公开工作电话",
           "企业邮箱", "企业或部门转接", "限制 / 风险",
           "下一步核实", "价值 V", "履约置信 C"]
WIDTHS = [18, 33, 18, 22, 15, 9, 34, 54, 47, 24, 35, 30, 44, 23, 31, 33, 27, 23, 31, 33, 27, 34, 39, 48, 43, 13, 16]
PROJECTS, NOTES = ("项目与采购线索", "评分和阅读说明")
EVIDENCE_START = len(HEADERS)
EVIDENCE_COLUMN = get_column_letter(EVIDENCE_START + 1)
MIN_EVIDENCE_COLUMNS = 16
EXCEL_CELL_LIMIT = 32767
LINK_DISPLAY_LIMIT = 2048
NOTE_HEADERS = ["口径", "解释"]
CATEGORY = {"open": "已核实开放询价", "project": "项目级线索",
            "observation": "装机观察 / 暂无具体项目", "excluded": "暂缓 / 排除"}
FILTER_CATEGORY = {"open": "已核实开放询价", "project": "项目级需求信号",
                   "observation": "装机或潜在需求", "excluded": "暂缓或排除"}
PHASE = {"open": "询价文件", "investment": "投资或选型", "permit": "许可或环评", "installed": "装机或投产",
         "awarded": "授标或签约", "cancelled": "终止", "rental": "租赁", "transfer": "调拨",
         "closed": "窗口关闭"}
SCOPE = {"whole_plant": "整站", "mixing": "搅拌主机", "silos": "筒仓", "dust_collection": "除尘",
         "automation": "自动化", "other": "其他或待细分"}
EMAIL = re.compile(r"^[^\s@]+@[^\s@]+\.[^\s@]+$")
PHONE = re.compile(r"^\+?[\d ().–-]{7,}$")
UNKNOWN = "未核实"
GENERIC_MAILBOX = re.compile(r"^(?:info|contact|contacto|contato|comercial|sales|ventas|vendas|sac|atendimento|office|compras)@", re.I)
RULES = json.loads((Path(__file__).resolve().parents[1] / "src/presentation-rules.json").read_text(encoding="utf-8"))
NAME_FIRST = re.compile(r"^(" + RULES["name"] + r")(?:\s*[-–—|,，:：]\s*|\s*\n\s*|\s+is (?:the )?)("
                        + RULES["role"] + r")(?=$|\s*[-–—|,，.;；])", re.I)
ROLE_FIRST = re.compile(r"^(?:(?:neste ato representado\(a\) )?por seu )?(" + RULES["role"]
                        + r")\s*[-–—|,，:：]\s*(?:Sr\(a\)\.\s*)?(" + RULES["name"] + r")(?=$|\s*[-–—|,，.;；])", re.I)


def operating_fact(dossier, facts, today=None):
    today = today or date.today()
    cutoff = str(today.year - 2) + today.isoformat()[4:]
    names = set()
    for name in [dossier["name"], *dossier.get("aliases", [])]:
        if name.strip():
            names.add(name.strip())
        words = [w for w in re.findall(r"[A-Za-zÀ-ÿ一-龥]+", name) if not re.match(RULES["genericCompanyWord"], w, re.I)]
        if len(words) == 1 and len(words[0]) >= 4:
            names.add(words[0])
    subject = "(?:" + "|".join(map(re.escape, names)) + ")"
    action = "(?:" + RULES["projectQuote"] + ")"
    named_event = re.compile(r"(?:^|[^A-Za-zÀ-ÿ])" + subject + RULES["subjectToEvent"] + action
                             + "|" + RULES["passiveProject"] + subject + r"(?![A-Za-zÀ-ÿ])", re.I)
    def factory_output(fact):
        record = re.search(RULES["factoryQualityRecord"], fact["quote"], re.I)
        month = re.search(RULES["factoryRecordMonth"], fact["quote"], re.I)
        month_number = RULES["factoryRecordMonths"].index(normalized_name(month[1])) + 1 if month else 0
        source = (urlsplit(fact["sourceUrl"]).hostname or "").removeprefix("www.")
        return bool(record and month and fact["eventDate"].startswith(f"{month[2]}-{month_number:02d}")
            and source and any(identity["kind"] == "fact" and identity["category"] == "主体与地点"
            and (urlsplit(identity["sourceUrl"]).hostname or "").removeprefix("www.") == source
            and re.search(r"\b" + re.escape(record[1]) + r"\s*[-–]\s*F[ÁA]BRICA\b", identity["quote"], re.I)
            for identity in facts))
    recent = []
    for fact in facts:
        if (fact["kind"] != "fact" or not fact["sourceUrl"] or not fact["quote"]
                or re.search(RULES["notOperating"], fact["claim"] + " " + fact["quote"], re.I)
                or not re.fullmatch(r"\d{4}(?:-\d{2}(?:-\d{2})?)?", fact["eventDate"])):
            continue
        try:
            event = date.fromisoformat((fact["eventDate"] + "-01-01")[:10])
        except ValueError:
            continue
        if event.isoformat() < cutoff or event > today:
            continue
        if ((fact["category"] == "相关业务活跃" and
             (re.search(RULES["projectClaim"] + "|" + RULES["activityClaim"] + "|" + RULES["actualProduction"],
                        fact["claim"] + " " + fact["quote"], re.I)
              or factory_output(fact))) or
            (fact["category"] == "项目与采购角色" and names and re.search(RULES["projectClaim"], fact["claim"], re.I)
             and named_event.search(fact["quote"]))):
            recent.append(fact)
    return max(recent, key=lambda f: f["eventDate"], default=None)


def normalized_name(value):
    folded = "".join(ch for ch in unicodedata.normalize("NFD", value) if not unicodedata.category(ch).startswith("M"))
    return " ".join(folded.lower().split())


def pending_contact(c):
    status = c.get("status", "")
    return bool(re.search(RULES["pendingChannel"], c["role"] + " " + status, re.I)
                or re.search(r"待核|未核|未验证|unverified|pending",
                             re.sub(RULES["untestedMailDelivery"], "", status, flags=re.I), re.I))


def historical_role(facts, name, role, url):
    if not name.strip():
        return False
    for fact in facts:
        context = fact["claim"] + " " + fact["quote"]
        if fact["category"] != "联系渠道" or normalized_name(name) not in normalized_name(context):
            continue
        year = re.match(r"^\d{4}", fact["eventDate"])
        dated = year and int(year[0]) < date.today().year - 2
        if (dated or re.search(RULES["historicalRole"], context, re.I)) and (
                fact["sourceUrl"] == url or role.strip() and normalized_name(role) in normalized_name(fact["quote"])):
            return True
    return False


def legacy_people(facts):
    for f in facts:
        if (f["category"] != "联系渠道" or not re.match(r"^核心人物\s*[:：]", f["claim"])
                or not f["sourceUrl"] or re.search(RULES["historicalRole"], f["claim"] + " " + f["quote"], re.I)):
            continue
        quote = f["quote"].strip()
        if pair := NAME_FIRST.match(quote):
            name, role = pair.groups()
        elif pair := ROLE_FIRST.match(quote):
            role, name = pair.groups()
        else:
            continue
        if (re.search(RULES["notPerson"], name, re.I) or
                normalized_name(name) not in normalized_name(f["claim"]) or
                any(not re.match(r"^(?:[A-ZÀ-ÖØ-Þ一-龥]|d[aeo]s?$|van$|von$|del$|y$)", word) for word in name.split())):
            continue
        yield {"name": name, "role": role, "sourceUrl": f["sourceUrl"], "quote": quote}


def ranked_people(dossier, facts):
    by_name = {}
    people = [*dossier.get("people", []), *legacy_people(facts)]
    for p in people:
        if all(p.get(k, "").strip() for k in ("name", "sourceUrl", "quote")):
            key = normalized_name(p["name"])
            role = "" if historical_role(facts, p["name"], p["role"], p["sourceUrl"]) else p["role"]
            previous = by_name.get(key)
            if previous is None or (role and not previous["role"]):
                by_name[key] = {**p, "role": role, "channels": []}
    for c in dossier["contacts"]:
        if (c["kind"] == "person" and c["name"].strip() and c["channel"]
                and not GENERIC_MAILBOX.match(c["channel"].strip()) and not pending_contact(c)
                and (c.get("status", "").startswith("来源已披露") or
                     not historical_role(facts, c["name"], c["role"], c["sourceUrl"]))):
            key = normalized_name(c["name"])
            person = by_name.setdefault(key, {**c, "channels": []})
            if not person["role"] and c["role"]:
                person.update(role=c["role"], sourceUrl=c["sourceUrl"])
            if not any(normalized_name(old["channel"]) == normalized_name(c["channel"]) for old in person["channels"]):
                person["channels"].append(c)
    return sorted(by_name.values(), key=lambda p: (
        not any(EMAIL.fullmatch(c["channel"]) or PHONE.fullmatch(c["channel"]) for c in p["channels"]),
        not re.search(RULES["priorityRole"], p["role"], re.I)))


KEY_ROLE = re.compile(
    r"董事|总裁|首席|创始人|厂长|总经理|副总|负责人|经理|主管|总监|"
    r"\b(?:CEO|COO|CFO|director|diretor|directeur|directrice|diretora|administrador[a]?|"
    r"president|président|presidente|chairman|manager|gerente|owner|founder|head|responsable|responsável)\b",
    re.I,
)
NON_KEY_ROLE = re.compile(
    r"助理|实习|前台|普通职员|技术员|操作员|\b(?:assistant|assistente|intern|trainee|receptionist|analyst|analista|technician|técnico|technicien|clerk|operator)\b",
    re.I,
)


KEY_SHARED_MAILBOX = re.compile(
    r"^(?:admin|achats?|procurement|purchasing|support|recrute|hr|finance|marketing|service)[._+0-9-]*@",
    re.I,
)


def contact_value_key(value):
    return re.sub(r"\D", "", value) if PHONE.fullmatch(value.strip()) else normalized_name(value)



def key_contact_rows(dossier, people, office_values):
    by_name = {normalized_name(p["name"]): p for p in people}
    supplied = dossier.get("keyContacts")
    candidates = people if supplied is None else supplied.get("people", []) if supplied.get("status") == "found" else []
    result = []
    seen = set()
    for candidate in candidates:
        name = candidate.get("name", "").strip()
        key = normalized_name(name)
        person = by_name.get(key) if supplied is None else candidate
        if not name or not person or key in seen or (supplied is not None and
                (not person.get("sourceUrl") or not person.get("quote"))):
            continue
        role = person.get("role", "").strip()
        if not role or NON_KEY_ROLE.search(role) or re.search(RULES["historicalRole"], role, re.I):
            continue
        if supplied is None and not KEY_ROLE.search(role):
            continue
        values = [c["channel"].strip() for c in person.get("channels", [])
                  if (supplied is None or (c.get("kind") == "person"
                      and normalized_name(c.get("name", "")) == key and c.get("sourceUrl") and not pending_contact(c)))
                  and contact_value_key(c["channel"]) not in office_values
                  and not GENERIC_MAILBOX.match(c["channel"].strip())
                  and not KEY_SHARED_MAILBOX.match(c["channel"].strip())]
        result.append((name, role,
                       lines([v for v in values if EMAIL.fullmatch(v)]),
                       lines([v for v in values if PHONE.fullmatch(v)])))
        seen.add(key)
        if len(result) == 2:
            break
    return result


def contact_cells_for(rows):
    values = [value or UNKNOWN for row in rows for value in row]
    return values + [UNKNOWN] * (8 - len(values))


def selected_contact_expectation(dossier):
    if dossier.get("keyContacts") is None:
        return None
    deep = dossier.get("deepResearch") or {}
    office_values = {contact_value_key(c["channel"]) for c in dossier.get("contacts", [])
                     if c["kind"] != "person"}
    office_values.update(contact_value_key(item["value"]) for item in dossier.get("disclosures") or []
                         if item["field"] == "office")
    office_values.update(contact_value_key(v) for v in (deep.get("corporateEmail"), deep.get("corporatePhone")) if v)
    return contact_cells_for(key_contact_rows(dossier, [], office_values))


def contact_priority(c):
    role = c["role"].replace("税务登记", "登记") if c["kind"] == "general" else c["role"]
    context = " ".join((role, c["name"] if c["kind"] == "department" else "", c["channel"].split("@")[0]))
    if re.search(RULES["restrictedContact"], context, re.I) or re.search(r"@[^/\s@]*(?:contab|accountan)", c["channel"], re.I):
        return 3
    if re.search(RULES["commercialContact"], context, re.I) or re.search(RULES["commercialContact"], c["channel"], re.I):
        return 0
    return 1 if c["kind"] == "general" else 2


def pending_lines(d, visible_work_channels=()):
    website = d.get("unverifiedWebsite")
    if website and website.get("url"):
        yield "候选官网（归属待核实） " + " · ".join(filter(None, (website["url"], website.get("reason"), website.get("sourceUrl"))))
    for address in d.get("unverifiedAddresses", []):
        yield "地址待核实 " + " · ".join(filter(None, (address["address"], address["sourceUrl"])))
    for key, label in (("unverifiedPeople", "人员及职位待核实"), ("unverifiedContacts", "联系渠道待核实")):
        leads = list(d.get(key, []))
        if key == "unverifiedContacts":
            leads.extend(c for c in d.get("contacts", []) if pending_contact(c))
        for lead in leads:
            if key == "unverifiedContacts" and (normalized_name(lead.get("name", "")), normalized_name(lead.get("channel", ""))) in visible_work_channels:
                continue
            yield label + " " + " · ".join(lead[k] for k in ("name", "role", "channel", "status", "sourceUrl") if lead.get(k))


def pending_work_channels(d, contacts, current_keys):
    company_channels = {normalized_name(c["channel"]) for c in contacts if c["kind"] != "person"}
    seen = set(current_keys)
    pending = [*d.get("unverifiedContacts", []), *(c for c in contacts if pending_contact(c))]
    for c in pending:
        name, value, source = c.get("name", "").strip(), c.get("channel", "").strip(), c.get("sourceUrl", "")
        key = (normalized_name(name), normalized_name(value))
        context = " ".join((c.get("role", ""), c.get("status", "")))
        if (c.get("kind") != "person" or not name or not source.startswith(("http://", "https://"))
                or not (EMAIL.fullmatch(value) or PHONE.fullmatch(value))
                or GENERIC_MAILBOX.match(value) or key[1] in company_channels or key in seen
                or re.search(RULES["contactOtherScope"], context, re.I)
                or re.search(RULES["restrictedContact"], context, re.I)):
            continue
        seen.add(key)
        historical = re.search(RULES["contactHistoricalLead"], context, re.I)
        if historical and not re.search(r"20[0-9]{2}[^。；]{0,32}(?:招股|报价|监测|证明|报告|公告|附件|名录|文件)", context, re.I):
            # An undated old channel with only a generic note stays in the
            # evidence gaps until the role and scope can be traced.
            continue
        label = "历史工作渠道，现任及有效性待核" if historical else "工作渠道线索待核"
        yield key, label + " · " + " · ".join(filter(None, (name, c.get("role"), value, c.get("status"), source)))


def field_gap_notes(d):
    for audit in d.get("fieldAudit", []):
        if not audit.get("field") or not audit.get("status") or audit["status"] in {"已核实", "来源已披露"}:
            continue
        reviews = [r for r in (audit.get("second"), audit.get("first")) if r]
        review = next((r for r in reviews if r.get("outcome") != "未完成"), reviews[0] if reviews else {})
        detail = " ".join(str(review.get("detail") or "").split())[:180]
        attempts = review.get("attempts") or []
        trail = str(attempts[0])[:180] if not detail and attempts else ""
        yield " · ".join(filter(None, (audit["field"], audit["status"], detail or trail)))


def identity(name):
    name = re.sub(r"\b(?:private|pvt|limited|ltd)\b", "", name.casefold())
    return re.sub(r"[^\w]", "", name)


def discovered_rows(data, source):
    if data.get("deliverySnapshot"):
        return
    if "batches" in data:
        runs = [json.loads(path.read_text(encoding="utf-8-sig"))
                for batch in data["batches"] if batch.get("id")
                if (path := source.parent / (batch["id"] + ".json")).is_file()]
    else:
        runs = [data]
    for run in runs:
        addressed = {identity((e.get("payload") or {}).get("candidateKey") or (e.get("payload") or {}).get("candidateName") or e["message"].split("：", 1)[-1])
                     for e in run.get("events", []) if e["kind"] == "excluded"}
        for row in (*run.get("qualified", []), *run.get("cards", []), *run.get("pending", [])):
            dossier = row["dossier"]
            addressed.update(identity(x) for x in (dossier.get("candidateNames") or [dossier.get("candidateName") or dossier["name"]]))
        for candidate in run.get("run", {}).get("checkpoint", {}).get("discovery", {}).get("candidates", []):
            receipt_key = candidate.get("discoveryKey") or (
                candidate["name"] + (" @ " + candidate["location"] if candidate.get("location") else ""))
            if identity(receipt_key) in addressed:
                continue
            yield {"dossier": {"name": candidate["name"], "match": "pending", "score": None,
                               "country": (run.get("run", {}).get("input") or {}).get("country", ""),
                               "city": candidate.get("location", ""),
                               "addresses": [], "contacts": [], "facts": [],
                               "website": "", "activity": "",
                               "unverifiedWebsite": {"url": candidate["website"], "sourceUrl": candidate["website"],
                                                     "reason": "初筛发现，尚待核对企业归属"},
                               "business": "候选初筛线索，待深查：" + candidate["reason"],
                               "fit": "", "size": "", "opportunity": "", "suggestion": ""}}


def related_sources(d, facts, deep):
    sources = {}

    def add(url, use):
        if not isinstance(url, str) or not url:
            return
        try:
            link = urlsplit(url)
            if link.scheme not in ("http", "https") or not link.hostname or link.username or link.password:
                return
        except ValueError:
            return
        sources.setdefault(url, set()).add(use)

    if d.get("website"):
        add(d["website"], "官网")
    add((d.get("websiteEvidence") or {}).get("sourceUrl"), "官网归属")
    for website in d.get("otherWebsites", []):
        add(website.get("url"), "同法人其他已核网站")
        add(website.get("sourceUrl"), "同法人其他网站归属")
    for fact in facts:
        add(fact.get("sourceUrl"), "已核 · " + fact["category"])
    for section in d.get("citedReport") or []:
        for source in section["sources"]:
            add(source["sourceUrl"], "研究报告 · " + source["title"])
    for item in d.get("reportEvidence") or []:
        add(item.get("sourceUrl"), {"independent-native":"原生独立审阅，执行器未复读","source-report":"原文刊载的机构渠道"}.get(
            item.get("reviewBasis"), "执行器核读报告原文"))
    for fact in d.get("sourceFacts") or []:
        add(fact.get("sourceUrl"), "来源披露 · " + fact["category"])
    for item in (d.get("discoveryResult") or {}).get("evidence", []):
        add(item.get("sourceUrl"), "发现原文 · 未独立复核" if item.get("basis") == "original" else "发现线索 · 待核")
    for item in d.get("projectSignals", []):
        add(item.get("sourceUrl"), "项目 · " + project_phase(item))
    for item in d.get("unverifiedProjectSignals", []):
        add(item.get("sourceUrl"), "项目状态待核")
    for key, use in (
        ("addresses", "公司地址"), ("people", "人员与职位"), ("unverifiedAddresses", "地址待核"),
        ("unverifiedPeople", "人员与职位待核"), ("unverifiedContacts", "渠道待核"),
    ):
        for item in d.get(key, []):
            add(item.get("sourceUrl"), use)
    for item in d.get("contacts", []):
        use = "渠道待核" if pending_contact(item) else "具名直联" if item["kind"] == "person" else "企业或部门渠道"
        add(item.get("sourceUrl"), use)
    selection = d.get("keyContacts") or {}
    if selection.get("status") == "found":
        for person in selection.get("people", []):
            add(person.get("sourceUrl"), "关键联系人任职")
            for channel in person.get("channels", []):
                if channel.get("kind") == "person" and normalized_name(channel.get("name", "")) == normalized_name(person["name"]) and not pending_contact(channel):
                    add(channel.get("sourceUrl"), "关键联系人渠道核查")
    candidate_site = d.get("unverifiedWebsite") or {}
    add(candidate_site.get("url"), "候选官网 · 归属待核")
    add(candidate_site.get("sourceUrl"), "官网归属待核线索")
    disclosed_fields = {"website": "官网", "brandWebsite": "品牌官网", "address": "公司地址",
                        "person": "联系人姓名", "role": "公开任职", "workPhone": "工作电话", "workEmail": "工作邮箱",
                        "office": "企业渠道", "business": "业务", "size": "规模", "activity": "经营动态", "project": "项目进展",
                        **PROFILE_DISCLOSURES}
    for item in d.get("disclosures", []):
        if item["field"] in disclosed_fields:
            add(item.get("sourceUrl"), "来源已披露 · " + disclosed_fields[item["field"]])
    for source in (d.get("enterpriseRating") or {}).get("sources", []):
        add(source, "企业初评")
    for review in d.get("sourceReviews", []):
        add(review.get("url"), "来源已读取，按档案判断字段" if review.get("checkedByExecutor") else "来源未独立证实")
    for item in deep.get("sources", []):
        fields = item.get("fields")
        add(item.get("url"), item.get("usage") or item.get("purpose") or
            ("旧版深查 · " + "、".join(fields) if isinstance(fields, list) else "旧版深查出处"))
    return [(url, " / ".join(sorted(uses))) for url, uses in sorted(sources.items())]


def lines(values, fallback=""):
    return "\n".join(dict.fromkeys(str(value).strip() for value in values if value and str(value).strip())) or fallback


def project_phase(signal):
    return {
        "establishment_consent": "建设许可或修订",
        "operation_consent": "运营许可或续期",
        "installation_application": "安装许可申请",
        "installation_regularization": "安装许可补办申请",
    }.get(signal.get("evidenceStatus")) or PHASE[signal["stage"]]


def verified_commercial_result(dossier, facts, cutoff, today):
    def words(text):
        return " ".join(re.findall(r"[a-z0-9]+", normalized_name(text)))

    names = [words(n) for n in [dossier.get("name", ""), *dossier.get("aliases", [])]]
    for fact in facts:
        event = fact.get("eventDate") or ""
        if fact.get("category") != "相关业务活跃" or not re.fullmatch(r"\d{4}(?:-\d{2}(?:-\d{2})?)?", event):
            continue
        try:
            full_date = date.fromisoformat((event + "-01-01")[:10]).isoformat()
        except ValueError:
            continue
        if not cutoff <= full_date <= today:
            continue
        quote = fact.get("quote") or ""
        source = fact.get("sourceUrl") or ""
        record = " " + words(source + " " + quote) + " "
        if not any(len(name) >= 5 and f" {name} " in record for name in names):
            continue
        if re.search(r"\b(?:forecast|projected|expected|targets?|could|would)\b", quote, re.I):
            continue
        if re.search(r"\b(?:reported|recorded|generated|earned)\b.{0,55}\b(?:revenue|sales|turnover)\b"
                     r"|\b(?:sales|volumes)\s+(?:increased|grew|rose|reached|declined|decreased)\b", quote, re.I):
            return fact
    return None


def evidence_scores(dossier, facts, sites, focus, category, activity, today=None):
    today = today or date.today()
    cutoff = str(today.year - 2) + today.isoformat()[4:]
    recent = (today - timedelta(days=366)).isoformat()
    facts = [f for f in facts if f.get("quote") and f.get("sourceUrl")]
    verified_identity = [f for f in facts if f["category"] == "主体与地点"]
    identity = bool(verified_identity or sites)
    equipment = bool(sites or any(f["category"] == "业务与设备场景" for f in facts))
    plants = {normalized_name(s["location"]) for s in sites if s.get("location")}
    capacity = any(f["category"] == "体量与设施" and
                   re.search(r"\d[\d.,]*\s*(?:m[³3]|m\s*3|mt|tph|tons?|立方米|吨|stations?|plants?|厂|站)\b", f["quote"], re.I)
                   for f in facts)
    network = len(plants) > 1 or any(
        f["category"] == "体量与设施" and re.search(r"\b(?:[2-9]|[1-9]\d+)\s+(?:batching |rmc |concrete )?(?:plants|sites|stations)\b",
                                               f["quote"], re.I) for f in facts)
    actual_install = any(s["stage"] == "installed" and cutoff <= s.get("eventDate", "") <= today.isoformat() for s in sites)
    result = verified_commercial_result(dossier, facts, cutoff, today.isoformat())
    operating = bool(activity or actual_install or result)
    opportunity = category in {"project", "open"} and bool(focus and focus.get("location") and focus.get("equipment"))
    open_window = category == "open" and bool(focus.get("responseRoute"))
    equipment_action = opportunity and (
        focus.get("stage") in {"investment", "open"} and focus.get("scope") not in {"other", None}
        or re.search(r"\b(?:new batching plant|kurulacak mobil santral|new rmc plant)\b", focus.get("quote", ""), re.I))
    timely_action = equipment_action and recent <= focus.get("eventDate", "") <= today.isoformat()
    conflicted = any(g.get("status") == "信息冲突" and g.get("category") in
                     {"主体与地点", "业务与设备场景"} for g in dossier.get("gaps", []))

    def host(url):
        try:
            return (urlsplit(url).hostname or "").removeprefix("www.")
        except ValueError:
            return ""

    own_site = host(dossier.get("website") or "")

    def publisher(url):
        domain = host(url)
        if domain and domain == own_site:
            return "company"
        # Filings on a stock exchange are still written by the issuer.
        if domain in {"kap.org.tr", "nsearchives.nseindia.com", "bseindia.com"}:
            return "company"
        if domain == "ecmpcb.in" or re.search(r"\.(?:gov|gob)(?:\.[a-z]{2})?$", domain):
            return "authority:" + domain
        return ""

    anchors = [s for s in sites if focus and focus.get("projectId") and
               all(normalized_name(s.get(field) or "") == normalized_name(focus.get(field) or "")
                   for field in ("projectId", "location", "scope", "equipment", "stage"))]
    company_quotes, authority_quotes = set(), set()
    for signal in anchors:
        origin = publisher(signal.get("sourceUrl") or "")
        excerpt = " ".join(re.findall(r"\w+", normalized_name(signal.get("quote") or "")))
        if len(excerpt) < 24 or re.search(r"\b(?:repost|reprint|转载|转述)\b", excerpt):
            continue
        if origin == "company" and re.search(r"\b(?:we|our|sirketimiz|tesisimiz|nosotros|nossa|nuestra)\b|我司|本公司", excerpt):
            company_quotes.add(excerpt)
        elif origin.startswith("authority:") and (
                signal.get("evidenceStatus") or
                re.search(r"\b(?:grant(?:ed|s)?|approv(?:al|ed|es)|izin|karar|concede)\b|批准|许可", excerpt)):
            authority_quotes.add(excerpt)
    independent = any(company not in authority and authority not in company
                      for company in company_quotes for authority in authority_quotes)
    published_identity = any(publisher(f["sourceUrl"]) for f in verified_identity)
    primary_project = bool(focus and publisher(focus.get("sourceUrl") or ""))
    executed = bool(focus and focus.get("stage") in {"installed", "awarded"} and
                    cutoff <= focus.get("eventDate", "") <= today.isoformat())
    approved = opportunity and focus.get("stage") == "permit" and focus.get("evidenceStatus") != "operation_consent"

    def subtotal(parts):
        return math.floor(sum(points for _, points in parts) + .5), "、".join(f"{label} {points}" for label, points in parts)

    value = ("未评", "待核企业归属、设备场景，或可定位厂站/经营/项目依据")
    if identity and equipment and (sites or operating or capacity) and not conflicted and category != "excluded":
        parts = [("明确目标设备动作" if equipment_action else "设备适用、采购范围未定", 35 if equipment_action else 17.5)]
        if opportunity:
            parts.append(("近一年明确设备动作" if timely_action or open_window else "有项目、时效或新购待核",
                          30 if timely_action or open_window else 15))
            if open_window:
                parts.append(("开放供货窗口", 20))
            elif equipment_action and focus.get("buyer"):
                parts.append(("候选设备包、接洽资格待核", 10))
        if network or capacity or plants:
            parts.append(("多厂址可回查" if network else "单厂址或有产能依据", 15 if network else 7.5))
        value = subtotal(parts)
    confidence = ("未评", "待核企业归属及近期经营或公开执行记录")
    if identity and (operating or executed or approved or primary_project) and not conflicted:
        parts = [("同法人及项目有原件" if primary_project or published_identity else "主体有可回查线索",
                  30 if primary_project or published_identity else 15)]
        if activity or actual_install:
            parts.append(("近期实际经营", 25))
        elif result:
            parts.append(("已公布销售或收入 " + result["eventDate"], 25))
        elif any(s.get("evidenceStatus") == "operation_consent" for s in sites):
            parts.append(("有运营许可，实际经营待核", 12.5))
        if executed:
            parts.append(("公开执行", 30))
        elif approved:
            parts.append(("同一项目许可或方案", 15))
        if independent:
            parts.append(("监管原件与发行人独立佐证同一项目", 15))
        elif primary_project or published_identity:
            parts.append(("有关键原件，独立佐证有限", 7.5))
        confidence = subtotal(parts)
    return value, confidence


PROFILE_DISCLOSURES = {"registration": "工商与登记", "ownership": "股权与法律事件", "finance": "财务披露",
                       "relatedOffice": "关联机构公开渠道", "profileFact": "其他公开来源事实"}


def qualified_contact_findings(dossier):
    lines = []
    for item in dossier.get("fieldAudit") or []:
        if item.get("status") != "已查未找到" or item["field"] == "地址":
            continue
        review = next((r for r in (item.get("second"), item.get("first")) if r and
                       r.get("outcome") == "已查未找到" and r.get("detail") and r.get("attempts")), None)
        if review:
            lines.append(f'{item["field"]} · 本轮已查未找到 · {review["detail"]}')
    return lines


def company_row(d, identifier, today):
    deep = d.get("deepResearch") or {}
    facts = [f for f in d.get("facts", []) if f["kind"] == "fact"]
    disclosures = d.get("disclosures") or []
    site = next((x for field in ("website", "brandWebsite") for x in disclosures if x["field"] == field), None)
    def disclosure_label(item):
        return " · ".join(filter(None, (
            "来源报告（执行器未独立复读）" if item.get("reviewBasis") == "independent-receipt" else "来源已披露",
            "品牌官网・法人归属待确认" if item["field"] == "brandWebsite" else "",
            "品牌资料・法人归属待确认" if item.get("scope") == "brand" and item["field"] != "brandWebsite" else "",
            item.get("purpose"),
            "来源日期 " + item["date"] if item.get("date") else "",
        )))
    contacts = list(d.get("contacts", []))
    names = list(d.get("people", []))
    disclosed_channels = {}
    addresses = list(d.get("addresses") or deep.get("address") or [])
    for item in d.get("reportEvidence") or []:
        if item.get("field") == "address" and item.get("value") and not any(
                normalized_name(item["value"]) == normalized_name(address["address"]) for address in addresses):
            addresses.append({"address": item["value"],
                              "type": " · ".join(filter(None,(item.get("purpose"),"核读的机构刊载地址")))})
    for item in disclosures:
        field, val = item["field"], item["value"]
        if field == "address" and not any(normalized_name(val) == normalized_name(a["address"]) for a in addresses):
            addresses.append({"address": val, "type": disclosure_label(item)})
        elif field == "person" and not any(normalized_name(val) == normalized_name(p["name"]) for p in names):
            names.append({"name": val, "role": "", "sourceUrl": item["sourceUrl"], "quote": item["quote"]})
        elif field == "role" and not any(normalized_name(item["name"]) == normalized_name(p["name"]) and p.get("role") for p in names):
            names.append({"name": item["name"], "role": val, "sourceUrl": item["sourceUrl"], "quote": item["quote"]})
        elif field in {"workPhone", "workEmail", "office"}:
            name = item["name"]
            key = (normalized_name(name), normalized_name(val))
            matching = next((i for i, c in enumerate(contacts) if normalized_name(c["channel"]) == key[1]
                             and (field == "office" and c["kind"] != "person" or field != "office" and c["kind"] == "person"
                                  and normalized_name(c["name"]) == key[0])), None)
            if matching is None or pending_contact(contacts[matching]):
                kind = "department" if field == "office" else "person"
                contact = dict(name=name, channel=val, kind=kind, role=item.get("purpose", "") if kind == "department" else "",
                               sourceUrl=item["sourceUrl"], status="来源已披露")
                if matching is None:
                    contacts.append(contact)
                else:
                    contacts[matching] = contact
                disclosed_channels[key] = disclosure_label(item)
    people = ranked_people({**d, "contacts": contacts, "people": names}, facts)
    if not people:
        people = [
            {**p, "channels": [{"channel": p.get(k, "").strip()} for k in ("email", "phone")
                              if p.get(k) and not GENERIC_MAILBOX.match(p[k].strip())]}
            for p in deep.get("contacts", []) if p.get("name", "").strip()
            and not re.search(RULES["historicalRole"], p.get("role", ""), re.I)
        ]
    channels = sorted((c for c in contacts if c["kind"] != "person" and not pending_contact(c)),
                      key=contact_priority)
    offices = [("专项事务 · " if contact_priority(c) == 3 else "") +
               " · ".join(filter(None, (c["name"], c["role"], c["channel"],
                          disclosed_channels.get((normalized_name(c["name"]), normalized_name(c["channel"])))))) for c in channels]
    if not offices:
        offices = [deep.get("corporateEmail"), deep.get("corporatePhone")]
    office_values = {contact_value_key(c["channel"]) for c in contacts if c["kind"] != "person"}
    office_values.update(contact_value_key(v) for v in (deep.get("corporateEmail"), deep.get("corporatePhone")) if v)
    key_rows = key_contact_rows(d, people, office_values)
    contact_cells = contact_cells_for(key_rows)
    named_channels = any(email or phone for _, _, email, phone in key_rows)
    current_keys = {(normalized_name(name), normalized_name(value))
                    for name, _, email, phone in key_rows
                    for value in (*email.splitlines(), *phone.splitlines())}
    selected_channels = {(normalized_name(name), contact_value_key(value))
                         for name, _, email, phone in key_rows
                         for value in (*email.splitlines(), *phone.splitlines())}
    other_named = [
        "其他具名工作联系 · " + " · ".join(filter(None, (person["name"], person["role"], c["channel"])))
        for person in people for c in person["channels"]
        if c.get("sourceUrl") and (EMAIL.fullmatch(c["channel"].strip()) or PHONE.fullmatch(c["channel"].strip()))
        and contact_priority(c) < 3 and not KEY_SHARED_MAILBOX.match(c["channel"].strip())
        and contact_value_key(c["channel"]) not in office_values
        and (normalized_name(person["name"]), contact_value_key(c["channel"])) not in selected_channels
    ]
    complete_person = named_channels
    if d.get("publicReport"):
        reported_offices = [
            item for item in d.get("reportEvidence") or []
            if item.get("field") == "office" and item.get("value")
        ]
        issued = {contact_value_key(item["value"]): item for item in disclosures if item["field"] == "office"}
        def referral(item):
            return re.search(r"投资者关系|集团转介|investor relations|relations investisseurs|\bir@",
                             item.get("purpose", "") + " " + item.get("value", ""), re.I)
        office_emails = lines([
            c["channel"].strip() + (" · 机构刊载渠道，未测送达"
              if contact_value_key(c["channel"]) in issued or "机构刊载渠道" in c.get("status", "") else "")
            for c in channels if EMAIL.fullmatch(c["channel"].strip()) and
            not referral(issued.get(contact_value_key(c["channel"]), {"value":c["channel"],"purpose":c["role"]}))
        ] or [deep.get("corporateEmail")], UNKNOWN)
        reported_emails = [item["value"] + " · 机构刊载渠道，未测送达" for item in reported_offices
            if EMAIL.fullmatch(item["value"]) and not referral(item) and item["value"] not in office_emails]
        if reported_emails:
            office_emails = lines([office_emails if office_emails != UNKNOWN else "", *reported_emails], UNKNOWN)
        offices = [line + (" · 机构刊载渠道，未实拨或未测送达"
            if any(item["value"] in line for item in issued.values()) else "") for line in offices if line]
        offices.extend(" · ".join(filter(None, (item.get("purpose"), item["value"], "机构刊载渠道，未实拨或未测送达")))
            for item in reported_offices if not any(item["value"] in line for line in offices))
        offices.extend("集团转介 · " + " · ".join(filter(None, (item.get("name"), item.get("purpose"), item["value"])))
            for item in disclosures if item["field"] == "relatedOffice")
        offices.extend("集团转介 · " + " · ".join(filter(None, (
                item.get("subject"), item.get("purpose"), item["value"], "原生独立审阅，执行器未复读")))
            for item in d.get("reportEvidence") or [] if item.get("field") == "relatedOffice" and item.get("value"))
        offices.extend(" · ".join(filter(None, (item.get("purpose"), item["value"])))
            for item in disclosures if item["field"] == "profileFact" and re.search("刊载传真|备案电话",item.get("purpose","")))
    else:
        office_emails = lines([c["channel"].strip() for c in channels if EMAIL.fullmatch(c["channel"].strip())]
                              or [deep.get("corporateEmail")], UNKNOWN)
    pending_work = dict(pending_work_channels(d, contacts, current_keys))
    usable_email = any(c["kind"] != "person" and contact_priority(c) < 3 and EMAIL.fullmatch(c["channel"].strip())
                       for c in channels) or bool(not channels and deep.get("corporateEmail") and
                                                  not re.search(RULES["restrictedContact"], deep["corporateEmail"], re.I))
    if d.get("publicReport") and reported_emails:
        usable_email = True
    website = d.get("website") or deep.get("website") or (site["value"] if site else "")
    website_cell = website + "\n" + disclosure_label(site) if site and not (d.get("website") or deep.get("website")) else website
    sites = d.get("projectSignals") or []
    pending = d.get("unverifiedProjectSignals") or []
    assessment = d.get("purchaseAssessment") or {}
    category = assessment.get("category") or ("excluded" if d["match"] == "excluded" else "observation")
    focus = assessment.get("focus") or {}
    score = deep.get("score", d.get("score"))
    grade = ("C1" if score is None or (not deep and d["match"] != "matched")
             else "AA" if score >= 8 else "A" if score >= 7 else "B" if score >= 4 else "C")
    activity = operating_fact(d, facts, today)
    rating = d.get("projectRating")
    if rating and rating.get("version") == 1:
        grade = rating["grade"]
        value, value_reason = rating.get("value"), rating["valueReason"]
        confidence, confidence_reason = rating.get("confidence"), rating["confidenceReason"]
        value = value if value is not None else "未评"
        confidence = confidence if confidence is not None else "未评"
    else:
        (value, value_reason), (confidence, confidence_reason) = evidence_scores(d, facts, sites, focus, category, activity, today)
    enterprise = d.get("enterpriseRating")
    if enterprise:
        grade = enterprise["grade"]
    reported_activity = [dict(kind="fact", category="相关业务活跃", sourceUrl=x["sourceUrl"],
                              quote=x["quote"], claim=x.get("purpose") or x["value"], eventDate=x.get("eventDate", x["date"]))
                         for x in disclosures if x["field"] == "activity" and
                         re.search(RULES["actualProduction"], x["quote"], re.I)]
    reported_recent = operating_fact(d, reported_activity, today)
    disclosed_activity = reported_recent and (not activity or activity["eventDate"] < reported_recent["eventDate"])
    display_activity = reported_recent if disclosed_activity else activity
    discovery = d.get("discoveryResult")
    cutoff = str(today.year - 2) + today.isoformat()[4:]
    verified_site = max((site for site in (discovery or {}).get("facilities", [])
                         if site.get("status") == "operating" and site.get("verification") and site.get("operatorQuote")
                         and site.get("sourceUrl") and re.fullmatch(r"\d{4}(?:-\d{2}(?:-\d{2})?)?", site.get("date", ""))
                         and cutoff <= (site["date"] + "-01-01")[:10] <= today.isoformat()),
                        key=lambda site: site["date"], default=None)
    challenged = any(site.get("statusReason") for site in (discovery or {}).get("facilities", []))
    if verified_site and (challenged or not display_activity or verified_site["date"] >= display_activity["eventDate"]):
        display_activity = {"eventDate": verified_site["date"]}
        disclosed_activity = False
    active_status = "活跃" if display_activity or deep.get("activity") == "活跃" else "不活跃"
    if challenged and not verified_site:
        display_activity = None
        active_status = ("不活跃" if any(site.get("status") == "closed" for site in discovery["facilities"])
                         else "未核实")
    if discovery and not d.get("fieldAudit") and not verified_site:
        grade = "未评级"
        active_status = "未核实"
    activity_date = (display_activity or {}).get("eventDate")
    location = lines([focus.get("location"), *(s.get("location") for s in sites)])
    displayed_location = lines([location, *("待核 · " + s["location"] for s in pending if s.get("location"))])
    missing = [label for present, label in (
        (website, "官网"), (addresses, "公司地址"), (usable_email, "企业业务邮箱"), (key_rows, "关键联系人"),
        (key_rows, "现任职位"), (named_channels, "个人工作直联"),
        (location or category not in {"open", "project"}, "项目地点"),
    ) if not present]
    conclusion = CATEGORY[category] + ("｜缺：" + "、".join(missing) if missing else "｜主要公开字段完整")
    project_complete = category in {"open", "project"} and bool(
        focus.get("equipment") and focus.get("location") and website and addresses and activity_date and complete_person)
    if category in {"open", "project"} and not activity_date:
        conclusion += "\n项目资料缺带日期的经营活动"
    conclusion += f"\n价值 V · {value_reason}\n履约置信 C · {confidence_reason}"
    boundaries = qualified_contact_findings(d)
    if boundaries:
        conclusion += "\n公开渠道核查\n" + lines(boundaries)
    if enterprise:
        conclusion = "企业初评 · " + enterprise["reason"] + "\n" + conclusion
        if rating:
            conclusion += "\n项目评级 · " + rating["grade"]
    if discovery and not d.get("fieldAudit"):
        conclusion = "公开原文支持 · 未逐家复核" if discovery["status"] == "source-supported" else "有出处 · 主体或匹配条件待核"
        if pending:
            conclusion += "｜采购线索另列 · 待独立核验"
    selection = d.get("keyContacts") or {}
    specialist = {
        "not_started": "专项待补查",
        "timed_out": "专项到时限，保留已核资料",
        "format_error": "专项回执格式或主体有误",
        "interrupted": "专项未完成",
        "policy_blocked": "专项受限，保留已核资料",
        "unverified_sources": "专项已返回，来源或主体未能核实",
    }.get(selection.get("specialist"))
    direct_status = ("已核实公开个人直联" if named_channels and selection else
                     {"transfer": "有明确企业转接渠道，暂无本人直联",
                      "not_publicly_found": "已核来源未见公开个人直联"}.get(selection.get("directStatus")))
    if specialist or direct_status:
        conclusion = " · ".join(s for s in (direct_status, specialist) if s) + "\n" + conclusion
    if d.get("researchStatus"):
        conclusion = d["researchStatus"] + "\n" + conclusion

    def project_line(s):
        return " · ".join(str(p) for p in (
            s.get("eventDate") or ("发布 " + s["sourceDate"] + " · 事件日期待核" if s.get("sourceDate") else "事件日期待核"),
            s.get("project"), s.get("projectId"), s.get("location"), SCOPE.get(s.get("scope")), s.get("equipment"),
            project_phase(s), ("买方线索 " + s["buyer"]) if s.get("buyer") else "",
            ("文件所列截止 " + s["deadline"]) if s.get("deadline") else "",
            ("原文响应入口 " + s["responseRoute"]) if s.get("responseRoute") else "", s.get("quote"),
            s.get("verificationNote"),
        ) if p)

    equipment = lines([
        assessment.get("explanation"),
        *(project_line(s) for s in sites),
        *[f["eventDate"] + " · " + f["claim"] if f["eventDate"] else f["claim"] for f in facts
          if f["category"] == "项目与采购角色" and f["claim"]],
        *["项目进展 · 来源披露 · " + " · ".join(filter(None, (f.get("eventDate"), f["claim"], f.get("subject"))))
          for f in d.get("sourceFacts") or [] if f["category"] == "项目与采购角色"],
        *["项目进展 · 来源已披露 · " + " · ".join(dict.fromkeys(filter(None, (x.get("purpose"), x["value"],
            "事件日期 " + x["eventDate"] if x.get("eventDate") else "",
            "来源日期 " + x["date"] if x.get("date") else "", "买方与采购窗口待核"))))
          for x in disclosures if x["field"] == "project"],
        "档案研判 · " + d["opportunity"] if d.get("opportunity") else "",
    ], UNKNOWN)
    scope_names = {"legal_entity": "法人", "group": "集团", "facility": "厂站", "project": "项目"}
    def reviewed_report_line(item):
        return " · ".join(dict.fromkeys(filter(None, (
            "原生独立审阅，执行器未复读" if item.get("reviewBasis") == "independent-native" else "",
            scope_names.get(item["scope"]), item.get("period"), item.get("claim"),
            "原文 " + item["quote"] if item["quote"] and item["quote"] not in item.get("claim", "") else "",
        ))))
    reviewed_report = d.get("reportEvidence") or []
    project_report = [reviewed_report_line(item) for item in reviewed_report if item["category"] == "项目与采购角色"]
    if project_report:
        equipment = lines([*project_report, equipment if equipment != UNKNOWN else ""], UNKNOWN)
    profile = [x for x in disclosures if x["field"] in {"business", "size", *PROFILE_DISCLOSURES}]
    background = lines([
        *["厂站 · " + " · ".join(filter(None, (facility["site"],
              {"operating": "在产", "pending": "在产待核", "closed": "停产",
               "project": "待建或在建", "non_production": "非生产"}.get(facility.get("status")),
              facility.get("process"), facility.get("capacity"), facility.get("date"))))
          for facility in (discovery or {}).get("facilities", [])],
        *[section["text"] + "\n依据：" + "、".join(dict.fromkeys(
            source["title"] for source in section["sources"])) for section in d.get("citedReport") or []],
        *[reviewed_report_line(item) for item in reviewed_report if item["category"] not in {"联系渠道","项目与采购角色"}],
        *[f["category"] + " · 来源披露 · " + " · ".join(filter(None, (f.get("eventDate"), f["claim"], f.get("subject"))))
          for f in d.get("sourceFacts") or [] if f["category"] not in {"项目与采购角色", "联系渠道"}],
        *[PROFILE_DISCLOSURES.get(x["field"], "厂站与规模" if x["field"] == "size" else "主营业务")
          + " · " + " · ".join(dict.fromkeys(filter(None, (x.get("name") if x["field"] == "relatedOffice" else "",
                                              x.get("purpose"), x.get("computedGrowth"), "原文：" + x["value"],
                                              ("来源日期 " + x["date"]) if x.get("date") else "",
                                              "来源报告（执行器未独立复读）" if x.get("reviewBasis") == "independent-receipt" else "来源已披露"))))
          for x in profile],
        *(value for value in (d.get("business"), d.get("fit"), d.get("size"), deep.get("analysis"))
          if not (profile or d.get("sourceFacts")) or value != "指定补全公开商务联系方式"),
        "员工人数：" + str(deep["employees"]) if deep.get("employees") else "",
        "成立时间：" + str(deep["founded"]) if deep.get("founded") else "",
        *[f["claim"] for f in facts if f["category"] in {"主体与地点", "体量与设施", "业务与设备场景"}],
        *["经营动态 · " + " · ".join(filter(None, (f["eventDate"], f["claim"]))) for f in facts
          if f["category"] == "相关业务活跃" and f["claim"]],
        *["经营动态 · 来源已披露 · " + " · ".join(filter(None, (f["eventDate"], f["claim"])))
          for f in reported_activity],
    ], UNKNOWN)
    risk = lines([
        *(project_phase(s) + " · " + s["location"] + " · " + s["equipment"] for s in sites
          if s.get("evidenceStatus") == "operation_consent" or
          s["stage"] in {"installed", "awarded", "cancelled", "rental", "transfer", "closed"}),
        *("项目状态待核 · " + project_line(s) for s in pending),
        *other_named,
        *pending_lines(d, pending_work),
        *pending_work.values(),
        *field_gap_notes(d),
        *(g["status"] + " · " + g["detail"] for g in d.get("gaps", []) if g.get("detail")),
        *[g for g in deep.get("gaps", []) if isinstance(g, str)],
        deep.get("attemptSummary"),
    ], "未记录专项限制")
    questions = lines(
        (" · ".join(filter(None, (s.get("projectId") or s.get("location"), SCOPE.get(s.get("scope")),
                                  s.get("nextQuestion"))))
         for s in [focus, *sites] if s.get("nextQuestion")),
        next((s["nextQuestion"] for s in pending if s.get("nextQuestion")), "") or d.get("suggestion") or "未记录",
    )
    row = [
        identifier, d["name"], d.get("city") or d.get("country") or UNKNOWN,
        assessment["score"] if assessment.get("score") is not None else "未评", grade, conclusion,
        equipment, background, active_status + ("\n" + activity_date + (" · 来源已披露" if disclosed_activity else "") if activity_date else ""),
        displayed_location or UNKNOWN, website_cell or UNKNOWN,
        lines([" · ".join(filter(None, (a.get("type"), a.get("address")))) for a in addresses], UNKNOWN),
        *contact_cells, office_emails, lines(offices, UNKNOWN), risk,
        questions, value, confidence,
    ]
    return row, category, not missing, project_complete, related_sources(d, facts, deep)


def write_sheet(book, name, subtitle, headers, widths, rows, *, title=None, summary="", merge_to=None):
    sheet = book.create_sheet(name)
    body_size = 14 if name == PROJECTS else 10
    sheet.sheet_view.showGridLines = False
    for i, value in enumerate((title or name, subtitle, summary), 1):
        sheet.append([value])
        if value:
            sheet.merge_cells(start_row=i, start_column=1, end_row=i, end_column=merge_to or len(headers))
    sheet.append(headers)
    for values in rows:
        sheet.append(values)
        row_no = sheet.max_row
        visible_lines = max(sum(max(1, math.ceil(
            sum(2 if unicodedata.east_asian_width(char) in {"W", "F"} else 1 for char in line)
            / max(8, width * .72 * 10 / body_size)))
                                for line in str(value).splitlines()) if str(value).splitlines() else 1
                            for value, width in zip(values, widths))
        # Excel caps row height at 409 pt; the full value remains in the cell.
        sheet.row_dimensions[row_no].height = min(409, max(32, (body_size + 5) * visible_lines + 10))
    for cells in sheet.iter_rows():
        for cell in cells:
            if isinstance(cell.value, str):
                cell.data_type = "s"
            title = cell.row in (1, 4)
            cell.font = Font(name="Arial", color="FFFFFF" if title else "23364C", bold=title,
                             size=body_size if cell.row >= 5 else 16 if cell.row == 1 else 10)
            cell.alignment = Alignment(vertical="top", wrap_text=True)
            cell.fill = PatternFill("solid", fgColor="123454" if title else
                                    "E5EEF8" if cell.row == 2 else "F0F5FA" if cell.row % 2 == 0 else "FFFFFF")
    for index, width in enumerate(widths, 1):
        sheet.column_dimensions[get_column_letter(index)].width = width
    sheet.row_dimensions[1].height = 28
    sheet.row_dimensions[2].height = 26
    if summary:
        sheet.row_dimensions[3].height = 25
    sheet.row_dimensions[4].height = 36
    sheet.freeze_panes = "A5"
    if name != NOTES:
        sheet.auto_filter.ref = f"A4:{get_column_letter(len(headers))}{max(4, sheet.max_row)}"
    return sheet


def entity_key(item, market):
    if item.get("id"):
        return "id:" + str(item["id"])
    d = item["dossier"]
    country = normalized_name(d.get("country") or market)
    # Historical documents lack a company ID. Compare an explicit legal
    # identity range, and only collapse exact repeats when none is recorded.
    address = d.get("addresses") or (d.get("deepResearch") or {}).get("address") or []
    city = normalized_name(d.get("city") or "")
    office = tuple(sorted(normalized_name(a["address"]) for a in address if a.get("address")))
    name = re.sub(r"[^\w]", "", normalized_name(d["name"]))
    if office:
        return json.dumps([country, name, city, office], ensure_ascii=False)
    return sha256(json.dumps(d, sort_keys=True, ensure_ascii=False).encode()).hexdigest()


def evidence_cell(url, use):
    label = " ".join(use.split())
    if len(url) <= LINK_DISPLAY_LIMIT:
        return label, url, None
    text = f"{label}\n{url}"
    if len(text.encode("utf-16-le")) // 2 <= EXCEL_CELL_LIMIT:
        return text, None, None
    return f"{label}\n超长网址见同行末列", None, url


def url_fragments(url):
    start = units = 0
    for index, char in enumerate(url):
        width = 2 if ord(char) > 0xFFFF else 1
        if units + width > EXCEL_CELL_LIMIT:
            yield url[start:index]
            start, units = index, 0
        units += width
    yield url[start:]


def append_public_facts(sheet, companies, receipts=None):
    fields_to_show = {**PROFILE_DISCLOSURES, "website": "官网", "brandWebsite": "品牌官网",
                      "address": "场所地址", "office": "企业业务渠道", "project": "项目及设备",
                      "business": "主营业务", "size": "厂站及规模", "activity": "实际经营"}
    if receipts is not None:
        fields_to_show.update(person="具名联系人", role="现任职务", workPhone="公开工作电话", workEmail="公开工作邮箱")
    rows = []
    for report_id, dossier in companies:
        identity = (report_id, dossier["name"])
        collected = {}
        raw = [(f.get("category"), "执行器核对原文", f.get("claim"),
                "\n".join(filter(None, (f.get("quote"), ("主体抬头：" + f["entityQuote"]) if f.get("entityQuote") else "",
                                         ("同页表头：" + f["contextQuote"]) if f.get("contextQuote") else ""))),
                f.get("eventDate"), "", f.get("sourceUrl"))
               for f in dossier.get("facts", []) if f.get("kind") == "fact"]
        raw.extend((f["category"], "来源披露／未独立复核", f["claim"] + " · " + f["subject"],
                    "\n".join(filter(None, (f.get("quote"), ("主体抬头：" + f["entityQuote"]) if f.get("entityQuote") else "",
                                             ("同页表头：" + f["contextQuote"]) if f.get("contextQuote") else ""))),
                    f.get("eventDate"), "", f.get("sourceUrl"))
                   for f in dossier.get("sourceFacts") or [])
        raw.extend((fields_to_show[x["field"]],
                    "来源报告（执行器未独立复读）" if x.get("reviewBasis") == "independent-receipt" else "来源披露／未独立复核",
                    " · ".join(dict.fromkeys(filter(None, (x.get("subject"), x.get("name"),
                                                          x.get("purpose"), x.get("value"), x.get("computedGrowth"))))),
                    "\n".join(filter(None, (x.get("quote"), ("主体抬头：" + x["entityQuote"]) if x.get("entityQuote") else "",
                                               ("同页表头：" + x["contextQuote"]) if x.get("contextQuote") else ""))),
                    x.get("eventDate"), x.get("date"), x.get("sourceUrl"))
                   for x in dossier.get("disclosures", []) if x["field"] in fields_to_show)
        if receipts is not None and dossier.get("researchStatus") != "两轮完成":
            candidate_keys = set(dossier.get("candidateNames") or []) | {dossier.get("candidateName")}
            for key in candidate_keys.intersection(receipts):
                receipt = receipts[key]
                for stage in ("submission", "contact_followup"):
                    result = receipt.get(stage) or {}
                    raw.extend((f.get("category"), "阶段回执／待核", f.get("claim"), f.get("quote"),
                                f.get("eventDate"), "", f.get("sourceUrl"))
                               for f in result.get("facts", []) if f.get("kind") == "fact")
        for field, status, claim, quote, event, source_day, url in raw:
            if not (claim and quote and url and field):
                continue
            try:
                parsed = urlsplit(url)
                if parsed.scheme not in ("http", "https") or not parsed.hostname or parsed.username or parsed.password:
                    continue
            except ValueError:
                continue
            record_key = (url, " ".join(claim.split()), " ".join(quote.split()), event or "", source_day or "")
            collected.setdefault(record_key, (*identity, field, status, claim, quote, event or "", source_day or "", url))
        rows.extend(collected.values())
    if not rows:
        return

    title_row = sheet.max_row + 3
    sheet.cell(title_row, 1, "本轮完整来源事实")
    sheet.merge_cells(start_row=title_row, end_row=title_row, start_column=1, end_column=9)
    sheet.cell(title_row, 1).font = Font(name="Arial", color="FFFFFF", bold=True, size=14)
    sheet.cell(title_row, 1).fill = PatternFill("solid", fgColor="123454")
    sheet.row_dimensions[title_row].height = 23
    sheet.append(["企业 ID", "企业", "字段", "证据级别", "中文事实与适用范围", "连续原文与同页表头",
                  "事件日期", "来源日期", "公开原文"])
    for cell in sheet[title_row + 1]:
        cell.font = Font(name="Arial", color="FFFFFF", bold=True, size=10)
        cell.fill = PatternFill("solid", fgColor="346353")
    for values in rows:
        url = values[-1]
        sheet.append([*values[:-1], "打开来源" if len(url) <= LINK_DISPLAY_LIMIT else url])
        row = sheet.max_row
        if len(url) <= LINK_DISPLAY_LIMIT:
            sheet.cell(row, 9).hyperlink = url
        elif len(url.encode("utf-16-le")) // 2 > EXCEL_CELL_LIMIT:
            for column, part in enumerate(url_fragments(url), 9):
                sheet.cell(row, column, part)
                sheet.column_dimensions[get_column_letter(column)].width = 40
        for cell in sheet[row]:
            if cell.value is None:
                continue
            cell.data_type = "s"
            cell.font = Font(name="Arial", color="0563C1" if cell.hyperlink else "23364C",
                             underline="single" if cell.hyperlink else None, size=10)
            cell.alignment = Alignment(vertical="top", wrap_text=True)
            cell.fill = PatternFill("solid", fgColor="F0F5FA" if row % 2 == 0 else "FFFFFF")
        longest = max(len(str(values[4])), len(str(values[5])))
        sheet.row_dimensions[row].height = min(409, max(30, (math.ceil(longest / 60) + 1) * 15))
    for column, width in enumerate([22, 25, 54, 72, 15, 15, 32], 3):
        sheet.column_dimensions[get_column_letter(column)].width = width
    return title_row + 2, rows


def export(source, destination):
    data = json.loads(source.read_text(encoding="utf-8-sig"))
    run = data.get("run") or {}
    cards = data.get("cards") or []
    exclusions = [{"dossier": e["payload"]["dossier"]} for e in data.get("events", [])
                  if e["kind"] == "excluded" and (e.get("payload") or {}).get("dossier")]
    rows = {}
    candidates = [*cards, *data.get("qualified", []), *data.get("pending", []),
                  *exclusions, *discovered_rows(data, source)]
    for item in candidates:
        d = item["dossier"]
        if not d["name"].strip():
            continue
        rows.setdefault(entity_key(item, (run.get("input") or {}).get("country") or ""), item)
    run_date = (run.get("updated_at") or run.get("created_at") or "")[:10]
    try:
        today = date.fromisoformat(run_date) if run_date else date.today()
    except ValueError:
        today = date.today()
    batch = run.get("id") or source.stem
    project_rows, other_rows = [], []
    evidence_by_id = {}
    companies_by_id = {}
    evidence_columns = MIN_EVIDENCE_COLUMNS
    open_count = complete_count = matched_complete = excluded_count = new_count = 0
    has_relations = False
    for entity, item in rows.items():
        identifier = "AG-" + sha256((batch + "|" + entity).encode()).hexdigest()[:12].upper()
        companies_by_id[identifier] = item["dossier"]
        row, category, complete, project_complete, sources = company_row(item["dossier"], identifier, today)
        evidence = [evidence_cell(url, use) for url, use in sources]
        evidence_by_id[identifier] = evidence
        evidence_columns = max(evidence_columns, len(evidence))
        row.insert(2, FILTER_CATEGORY[category])
        row.extend(display for display, _, _ in evidence)
        is_project = category in {"open", "project"}
        (project_rows if is_project else other_rows).append(row)
        open_count += int(category == "open")
        excluded_count += int(category == "excluded")
        complete_count += int(complete and category != "excluded")
        matched_complete += int(project_complete)
        new_count += int(item.get("relation") == "新增")
        has_relations |= bool(item.get("relation"))
    for group in (project_rows, other_rows):
        group.sort(key=lambda row: (-(row[4] if isinstance(row[4], int) else -1), row[1].casefold()))
    submitted = {identity(payload["company"]) for event in data.get("events", [])
                 if event["kind"] == "first_round_submitted" and (payload := event.get("payload") or {}).get("company")}
    studied = sum(bool(item["dossier"].get("facts") or item["dossier"].get("deepResearch")
                       or item["dossier"].get("fieldAudit") or item["dossier"].get("projectSignals")
                       or item["dossier"].get("researchStatus") == "Pro 已调查"
                       or identity(item["dossier"].get("candidateName") or item["dossier"]["name"]) in submitted
                       or item["dossier"].get("match") == "excluded") for item in rows.values())
    target = (run.get("input") or {}).get("target", "未记录")
    profile = run.get("input") or {}
    market_product = " · ".join(str(profile[key]) for key in ("country", "product") if profile.get(key))
    new_summary = f"新增 {new_count} 家／沿用复核 {sum(item.get('relation') in {'更新', '沿用'} for item in rows.values())} 家" if has_relations else "新增未记录"
    observations = len(other_rows) - excluded_count
    summary = (f"目标 {target} 家｜入表 {len(rows)} 家｜{new_summary}｜项目级 {len(project_rows)} 家（资料完整 {matched_complete} 家）｜"
               f"装机或潜在需求 {observations} 家｜暂缓或排除 {excluded_count} 家｜已核实开放询价 {open_count} 家")
    notices = [
        ("主表怎么筛选", f"用主表 C 列「线索类型」筛选。证据从 {EVIDENCE_COLUMN} 列起逐格排列，普通链接可直接打开。长段落到达 Excel 行高上限时可在编辑栏查看全文。超长网址分段保存在同行右端，按列顺序拼接。"),
        ("本轮覆盖", f"目标 {target} 家 · 交付 {len(rows)} 家 · 去重覆盖（不含排除）{len(rows)-excluded_count} 家 · 已有调查档案或排除记录 {studied} 家 · 仅发现待查 {len(rows)-studied} 家"),
        ("采购分类", f"项目级 {len(project_rows)} 家，其中已核实开放询价 {open_count} 家。装机观察或暂无具体项目 {len(other_rows)-excluded_count} 家，暂缓或排除 {excluded_count} 家。"),
        ("资料完整", f"档案主要公开字段完整 {complete_count} 家。另按项目完整口径计 {matched_complete} 家，要求同一项目有设备与地点，企业有已核官网、公司地址、带日期的经营活动，以及同一名现任负责人有公开工作直联。企业通用邮箱不替代个人直联。"),
        ("采购可能性 0–9", "9＝核实邀约方、具体设备范围、仍有效的截止期与实际提交入口。近期具体投资或选型 7，较早投资 6。具体环评或许可等 5–6。超过约两年及装机观察 3–4。关闭、取消、租赁、授标或调拨 1–2。无法证实时未评。"),
        ("企业初评（F 列）", "供人工复评。以公开的相关业务、厂站规模、员工、地域覆盖或公开规模等级为依据。头部多厂或全国性企业可为 AA，大型或跨区经营企业可为 A，中型／区域企业为 B，小型／单点企业为 C，缺可用业务或规模依据为 C1。旧档仍展示历史等级。"),
        ("项目评级（G 列）", "项目档案仍独立记录 V/C 评级及理由，采购可能性单列。企业初评依据规模及业务，未发现采购、直联或 V/C 缺项不作为扣级条件。"),
        ("关键联系人", "每组姓名、现任职位、可公开归属本人的工作邮箱和电话均独立展示；只有一位时第二组保留未核实，企业邮箱及部门渠道另列。"),
        ("来源已披露", "有连续公开原文且字段归属清楚的值可入主字段；证据列附直接来源。品牌官网与法人的关系、历史岗位以及电话接通或邮箱投递状态另示。"),
        ("价值 V（0–100）", "各项只取零、半分或满分，总分四舍五入。设备匹配 35，近期明确动作 30，可接洽设备包 20，经营规模 15。建设许可可支持项目线索；只证明设备适用、单站或采购边界未知时取相应半分。逐家依据在 G 列。"),
        ("履约置信 C（0–100）", "主体 30、运营 25、执行 30、交叉证据 15，各项取零、半分或满分后四舍五入。同项目许可只有执行半分。交叉满分要求监管原件和发行人独立佐证同一项目、地点、设备与阶段，公告原载转载按同一证据链。G 列列出得分依据。"),
        ("项目与反证", "同法人、同地点和同设备范围内，按编号或明确项目名称及事件时间核对。环评属于项目证据，采购状态需独立复核。"),
        ("活跃与日期", "不活跃表示本轮没有可核实的近期经营证据。活动日期只写已证实事件的实际日期。"),
        ("联系方式", "直属列按姓名列出公开工作渠道，企业、部门入口与专项渠道另列。未测试投递或接通。"),
        ("旧档及缺口", "无结构化项目证据的历史档案归观察。本轮原文不足、来源受限及未知字段保留待核。"),
    ]
    if data.get("coverageSummary"):
        notices.insert(2, ("运行与覆盖", data["coverageSummary"]))
    book = Workbook()
    book.remove(book.active)
    main_rows = [*project_rows, *other_rows]
    evidence_end = EVIDENCE_START + evidence_columns
    overflow_by_row = {}
    max_fragments = 0
    for row in main_rows:
        overflow_cells = []
        links = {}
        row.extend([None] * (evidence_end - len(row)))
        for i, (_, _, overflow) in enumerate(evidence_by_id[row[0]]):
            if not overflow:
                continue
            fragments = list(url_fragments(overflow))
            first = evidence_end + len(overflow_cells) + 1
            links[i] = (first, len(fragments))
            overflow_cells.extend(fragments)
        if links:
            overflow_by_row[row[0]] = links
            max_fragments = max(max_fragments, len(overflow_cells))
            row.extend(overflow_cells)
    headers = [*HEADERS, *(f"证据 {i}" for i in range(1, evidence_columns + 1)),
               *(f"超长网址片段 {i}" for i in range(1, max_fragments + 1))]
    main = write_sheet(book, PROJECTS, f"{today}｜在 C 列筛选「线索类型」，证据从 {EVIDENCE_COLUMN} 列起", headers,
                       [*WIDTHS, *([22] * evidence_columns), *([46] * max_fragments)], main_rows,
                       title=f"{market_product} · {PROJECTS}" if market_product else PROJECTS,
                       summary=summary, merge_to=8)
    for cells in main.iter_rows(min_row=5):
        company_id = cells[0].value
        for i, (cell, (_, target_url, overflow)) in enumerate(
            zip(cells[EVIDENCE_START:evidence_end], evidence_by_id[company_id])
        ):
            if target_url:
                cell.hyperlink = target_url
            elif overflow:
                first, _ = overflow_by_row[company_id][i]
                location = f"'{PROJECTS}'!{get_column_letter(first)}{cell.row}"
                cell.hyperlink = Hyperlink(ref=cell.coordinate, location=location)
            if cell.hyperlink:
                cell.font = Font(name="Arial", color="0563C1", underline="single", size=cell.font.sz)
    notes_sheet = write_sheet(book, NOTES, f"任务 {batch} · 现行评分口径与公开证据限制", NOTE_HEADERS, [24, 104], notices,
                              title="纳入、评分与下一步")
    plus = profile.get("workflow") == "customer-explore-plus"
    receipts = {item["candidate_name"]: item for item in data.get("researchReceipts", [])} if plus else None
    details = append_public_facts(notes_sheet, [(row[0], companies_by_id[row[0]]) for row in main_rows], receipts)
    if not plus:
        book.save(destination)
        verify_workbook(destination, headers, rows, evidence_by_id, overflow_by_row, evidence_end)
        return
    with NamedTemporaryFile(dir=destination.parent, suffix=".xlsx", delete=False) as temp:
        staging = Path(temp.name)
    try:
        book.save(staging)
        verify_workbook(staging, headers, rows, evidence_by_id, overflow_by_row, evidence_end,
                        main_rows, details, summary, notices, companies_by_id)
        staging.replace(destination)
    finally:
        staging.unlink(missing_ok=True)


def require_value(actual, expected, location):
    if (actual is None and expected == "") or actual == expected:
        return
    raise ValueError(f"Excel 回读差异 {location}：应为 {expected!r}，实际 {actual!r}")


def verify_workbook(path, headers, rows, evidence_by_id, overflow_by_row, evidence_end,
                    expected_rows=None, details=None, summary=None, notices=None, dossiers=None):
    verified = load_workbook(path)
    try:
        assert verified.sheetnames == [PROJECTS, NOTES]
        companies = set()
        expected_by_id = {row[0]: row for row in expected_rows} if expected_rows is not None else None
        if expected_by_id is not None:
            require_value(verified[PROJECTS]["A3"].value, summary, "主表 A3 汇总")
            for row_no, values in enumerate(notices, 5):
                for column, value in enumerate(values, 1):
                    cell = verified[NOTES].cell(row_no, column)
                    require_value(cell.value, value, f"说明表 {cell.coordinate}")
            if details:
                first, facts = details
                for row_no, values in enumerate(facts, first):
                    sheet = verified[NOTES]
                    for column, value in enumerate(values[:-1], 1):
                        cell = sheet.cell(row_no, column)
                        require_value(cell.value, value, f"说明表 {cell.coordinate} {values[0]}")
                    cell = sheet.cell(row_no, 9)
                    expected_url = values[-1]
                    if cell.hyperlink:
                        url = cell.hyperlink.target
                    else:
                        url = "".join(sheet.cell(row_no, column).value or ""
                                      for column in range(9, 9 + len(list(url_fragments(expected_url)))))
                    require_value(url, expected_url, f"说明表 {cell.coordinate} {values[0]} 原文链接")
        records = verified[PROJECTS].iter_rows(min_row=4)
        assert [cell.value for cell in next(records)] == headers
        for cells in records:
            company_id = cells[0].value
            if expected_by_id is not None:
                if company_id in companies or company_id not in expected_by_id:
                    raise ValueError(f"Excel 回读企业 ID 意外或重复 {company_id!r}（行 {cells[0].row}）")
                expected = expected_by_id[company_id]
                for cell, value, header in zip(cells[:EVIDENCE_START], expected, headers):
                    require_value(cell.value, value, f"{company_id} {header} {cell.coordinate}")
                direct = selected_contact_expectation(dossiers[company_id])
                if direct is not None:
                    for cell, value in zip(cells[13:21], direct):
                        require_value(cell.value, value, f"{company_id} 联系人结构化档案 {cell.coordinate}")
            assert company_id not in companies and cells[9].value.splitlines()[0] in {"活跃", "不活跃", "未核实"}
            evidence = []
            for i, cell in enumerate(cells[EVIDENCE_START:evidence_end]):
                if not cell.value:
                    continue
                hyperlink = cell.hyperlink
                overflow = None
                if i in overflow_by_row.get(company_id, {}):
                    first, count = overflow_by_row[company_id][i]
                    location = f"'{PROJECTS}'!{get_column_letter(first)}{cell.row}"
                    assert hyperlink and hyperlink.location == location
                    overflow = "".join(fragment.value for fragment in cells[first - 1:first - 1 + count])
                evidence.append((cell.value, hyperlink.target if hyperlink else None, overflow))
            require_value(evidence, evidence_by_id[company_id], f"{company_id} 主表证据链接")
            companies.add(company_id)
        if expected_by_id is not None:
            require_value(companies, set(expected_by_id), "主表企业集合")
        assert len(companies) == len(rows)
    finally:
        verified.close()


if __name__ == "__main__":
    source = Path(sys.argv[1])
    export(source, Path(sys.argv[2]) if len(sys.argv) > 2 else source.with_suffix(".xlsx"))

