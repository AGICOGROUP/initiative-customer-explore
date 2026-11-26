import json
import math
import re
import sys
import unicodedata
from datetime import date
from pathlib import Path

from openpyxl import Workbook, load_workbook
from openpyxl.styles import Alignment, Font, PatternFill
from openpyxl.utils import get_column_letter


HEADERS = ["客户等级", "公司名称", "地址", "官网", "邮箱", "公司规模（人数）",
           "成立时间", "公司分析", "活跃状态", "主联系人名称", "职位",
           "联系方式1（邮箱）", "联系方式2（电话）",
           "副联系人联系方式1（邮箱）", "副联系人联系方式2（电话）"]
WIDTHS = [11, 34, 52, 31, 30, 19, 16, 85, 34, 24, 26, 30, 25, 30, 25]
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
             re.search(RULES["projectClaim"] + "|" + RULES["activityClaim"], fact["claim"] + " " + fact["quote"], re.I)) or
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
                and not historical_role(facts, c["name"], c["role"], c["sourceUrl"])):
            key = normalized_name(c["name"])
            person = by_name.setdefault(key, {**c, "channels": []})
            if not person["role"] and c["role"]:
                person.update(role=c["role"], sourceUrl=c["sourceUrl"])
            if not any(normalized_name(old["channel"]) == normalized_name(c["channel"]) for old in person["channels"]):
                person["channels"].append(c)
    return sorted(by_name.values(), key=lambda p: (
        not any(EMAIL.fullmatch(c["channel"]) or PHONE.fullmatch(c["channel"]) for c in p["channels"]),
        not re.search(RULES["priorityRole"], p["role"], re.I)))


def contact_priority(c):
    role = c["role"].replace("税务登记", "登记") if c["kind"] == "general" else c["role"]
    context = " ".join((role, c["name"] if c["kind"] == "department" else "", c["channel"].split("@")[0]))
    if re.search(RULES["restrictedContact"], context, re.I) or re.search(r"@[^/\s@]*(?:contab|accountan)", c["channel"], re.I):
        return 3
    if re.search(RULES["commercialContact"], context, re.I) or re.search(RULES["commercialContact"], c["channel"], re.I):
        return 0
    return 1 if c["kind"] == "general" else 2


def pending_lines(d):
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
            yield label + " " + " · ".join(lead[k] for k in ("name", "role", "channel", "status", "sourceUrl") if lead.get(k))


def contact_value(contacts, pattern):
    return next((value for c in contacts if pattern.fullmatch(value := c["channel"].strip())), UNKNOWN)


def company_row(dossier):
    deep = dossier.get("deepResearch")
    if deep is not None:
        address = "\n".join(item["address"] for item in deep["address"] if item.get("address"))
        primary, secondary = (deep["contacts"] + [{}, {}])[:2]
        score = deep.get("score")
        grade = ("C1" if score is None else "AA" if score >= 8 else
                 "A" if score >= 7 else "B" if score >= 4 else "C")
        urls = [s["url"] for s in deep["sources"] if s.get("url")]
        corporate_email = deep.get("corporateEmail") or ""
        restricted_email = re.search(RULES["restrictedContact"], corporate_email, re.I)
        analysis = "\n".join(filter(None, [
            deep.get("analysis"),
            "公司或部门电话 " + deep["corporatePhone"] if deep.get("corporatePhone") else "",
            "专项事务邮箱 " + corporate_email if restricted_email else "",
            "副联系人 " + " · ".join(filter(None, (secondary.get("name"), secondary.get("role")))) if secondary else "",
            "补查 " + deep["attemptSummary"] if deep.get("attemptSummary") else "",
            "缺项 " + "、".join(deep["gaps"]) if deep.get("gaps") else "",
            *pending_lines(dossier),
            "来源 " + " | ".join(dict.fromkeys(urls)) if urls else "",
        ]))
        return [grade, dossier["name"], address or UNKNOWN, deep.get("website") or UNKNOWN,
                corporate_email if corporate_email and not restricted_email else UNKNOWN, deep.get("employees") or UNKNOWN,
                deep.get("founded") or UNKNOWN, analysis, deep["activity"],
                primary.get("name") or UNKNOWN, primary.get("role") or UNKNOWN,
                primary.get("email") or UNKNOWN, primary.get("phone") or UNKNOWN,
                secondary.get("email") or UNKNOWN, secondary.get("phone") or UNKNOWN]
    facts = [f for f in dossier["facts"] if f["kind"] == "fact"]
    contacts = dossier["contacts"]
    ranked = ranked_people(dossier, facts)
    primary, secondary = (ranked + [{}, {}])[:2]
    score = dossier["score"]
    grade = ("C1" if dossier["match"] != "matched" or score is None else
             "AA" if score >= 8 else "A" if score >= 7 else "B" if score >= 4 else "C")
    count = next((m.group(1) + "人" for f in facts
                  if (m := re.match(r"^员工人数\s*[:：]\s*([\d,，]+)\s*人", f["claim"]))), UNKNOWN)
    founded = next((m.group(1) for f in facts
                    if (m := re.match(r"^成立时间\s*[:：]\s*(\d{4}(?:-\d{2}(?:-\d{2})?)?)\b", f["claim"]))), UNKNOWN)
    shared = sorted((c for c in contacts if c["kind"] != "person" and not pending_contact(c)), key=contact_priority)
    business_channels = [c for c in shared if contact_priority(c) < 3]
    active = operating_fact(dossier, facts)
    reviews = dossier.get("sourceReviews")
    review_summary = ""
    if reviews is not None:
        read = sum(r["outcome"] == "read" for r in reviews)
        checked = sum(r.get("checkedByExecutor", False) for r in reviews)
        review_summary = f"二次网址核查 · 子代理报告已读 {read}/{len(reviews)} · 执行器下载正文 {checked}/{len(reviews)}"
    analysis = "\n".join(filter(None, [
        dossier["business"], dossier["fit"], dossier["size"], dossier["opportunity"],
        "官网归属依据 " + dossier["websiteEvidence"]["sourceUrl"]
        if dossier["website"] and dossier.get("websiteEvidence", {}).get("sourceUrl") else "",
        *["地址出处 " + a["address"] + " · " + a["sourceUrl"] for a in dossier["addresses"]],
        *[f["claim"] + ("（" + f["eventDate"] + "）" if f["eventDate"] else "")
          + " " + f["sourceUrl"] for f in facts if f is active or f["claim"].startswith(
              ("税务登记：", "主营产品与业务领域：", "核心人物：", "重大动态：", "补查："))],
        ("开发建议（研判） " + dossier["suggestion"]) if dossier["suggestion"] else "",
        *["已核实人员 " + " · ".join(filter(None, (p["name"], p["role"], p["sourceUrl"]))) for p in ranked],
        *["已核实个人渠道 " + " · ".join((p["name"], c["channel"], c["sourceUrl"]))
          for p in ranked for c in p["channels"]],
        *[("专项事务渠道 " if contact_priority(c) == 3 else "公司或部门渠道 ")
          + " · ".join(filter(None, (c["name"], c["role"], c["channel"], c["sourceUrl"]))) for c in shared],
        *pending_lines(dossier),
        *[item["field"] + " · " + item["status"] for item in dossier.get("fieldAudit", [])
          if item["status"] != "已核实"],
        review_summary,
        "来源 " + " | ".join(dict.fromkeys(f["sourceUrl"] for f in facts if f["sourceUrl"])) if facts else "",
    ]))
    return [grade, dossier["name"], "\n".join(a["address"] for a in dossier["addresses"]) or UNKNOWN,
            dossier["website"] or UNKNOWN, contact_value(business_channels, EMAIL), count, founded, analysis,
            "活跃" if active else "不活跃", primary.get("name") or UNKNOWN, primary.get("role") or UNKNOWN,
            contact_value(primary.get("channels", []), EMAIL), contact_value(primary.get("channels", []), PHONE),
            contact_value(secondary.get("channels", []), EMAIL), contact_value(secondary.get("channels", []), PHONE)]


def sheet(workbook, title, rows):
    tab = workbook.create_sheet(title)
    tab.append(HEADERS)
    for row in rows:
        values = company_row(row["dossier"])
        if title == "待核实":
            values[0] = "C1"
        tab.append(values)
        lines = sum(max(1, math.ceil(len(line) / 48)) for line in values[7].splitlines())
        height = min(409, max(96, lines * 15))
        tab.row_dimensions[tab.max_row].height = height
    for cells in tab.iter_rows():
        for cell in cells:
            cell.data_type = "s"
            cell.font = Font(name="Arial", color="FFFFFF" if cell.row == 1 else "23364C",
                             bold=cell.row == 1)
            cell.alignment = Alignment(vertical="top", wrap_text=True)
            cell.fill = PatternFill("solid", fgColor="123454" if cell.row == 1 else
                                    "F0F5FA" if cell.row % 2 == 0 else "FFFFFF")
    tab.row_dimensions[1].height = 30
    for index, width in enumerate(WIDTHS, 1):
        tab.column_dimensions[get_column_letter(index)].width = width
    tab.freeze_panes = "C2"
    tab.auto_filter.ref = tab.dimensions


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
        addressed = {identity((e.get("payload") or {}).get("candidateName") or e["message"].split("：", 1)[-1])
                     for e in run.get("events", []) if e["kind"] == "excluded"}
        for row in (*run.get("qualified", []), *run.get("cards", []), *run.get("pending", [])):
            dossier = row["dossier"]
            addressed.add(identity(dossier.get("candidateName") or dossier["name"]))
        for candidate in run.get("run", {}).get("checkpoint", {}).get("discovery", {}).get("candidates", []):
            if identity(candidate["name"]) in addressed:
                continue
            yield {"dossier": {"name": candidate["name"], "match": "pending", "score": None,
                               "addresses": [], "contacts": [], "facts": [],
                               "website": "", "activity": "",
                               "unverifiedWebsite": {"url": candidate["website"], "sourceUrl": candidate["website"],
                                                     "reason": "初筛发现，尚待核对企业归属"},
                               "business": "候选初筛线索，待深查：" + candidate["reason"],
                               "fit": "", "size": "", "opportunity": "", "suggestion": ""}}


def main():
    source = Path(sys.argv[1])
    data = json.loads(source.read_text(encoding="utf-8-sig"))
    workbook = Workbook()
    workbook.remove(workbook.active)
    cards = data.get("cards", [])
    rows = {}
    for row in [*data.get("qualified", []), *cards, *data.get("pending", []), *discovered_rows(data, source)]:
        dossier = row["dossier"]
        if dossier["match"] != "excluded" and dossier["name"].strip():
            key = row["id"] if data.get("deliverySnapshot") else identity(dossier["name"])
            rows.setdefault(key, row)
    sheet(workbook, "客户清单", rows.values())
    legend = workbook.create_sheet("等级说明")
    for row in [("等级", "口径"), ("AA", "8–9 分，优先"), ("A", "7 分，重点"),
                ("B", "4–6 分，常规"), ("C", "0–3 分，观察"), ("C1", "资料待核或暂无评分"),
                ("人员规模", "员工人数。设备、厂站、产能和营业收入在公司分析中"),
                ("收录范围", "通过初筛的企业统一列在客户清单。缺字段和还未深查的企业仍保留，C1 供优先补证"),
                ("活跃状态", "活跃＝有近期相关经营证据。不活跃＝未核到可证明持续经营的相关行业动态"),
                ("联系人", "个人渠道来自公开工作资料。公司总机列在公司分析")]:
        legend.append(row)
    for row in legend.iter_rows():
        for cell in row:
            cell.font = Font(name="Arial", bold=cell.row == 1)
    legend.column_dimensions["A"].width = 18
    legend.column_dimensions["B"].width = 75
    destination = Path(sys.argv[2]) if len(sys.argv) > 2 else source.with_suffix(".xlsx")
    workbook.save(destination)
    verified = load_workbook(destination, read_only=True)
    try:
        for title in ("客户清单", "待核实"):
            if title not in workbook.sheetnames:
                continue
            rows = verified[title].values
            if list(next(rows)) != HEADERS:
                raise ValueError(f"{title} 表头不符合交付要求")
            count = 0
            for row in rows:
                count += 1
                if row[0] not in {"AA", "A", "B", "C", "C1"} or row[8] not in {"活跃", "不活跃"}:
                    raise ValueError(f"{title} 第 {count + 1} 行有无效等级或活跃状态")
            if count != workbook[title].max_row - 1:
                raise ValueError(f"{title} 导出行数与汇总不一致")
            if data.get("deliverySnapshot") and count != len(cards):
                raise ValueError("Excel 客户清单与网页快照不一致")
    finally:
        verified.close()


if __name__ == "__main__":
    main()
