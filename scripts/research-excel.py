import json
import math
import re
import sys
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
PHONE = re.compile(r"^\+?[\d ().-]{7,}$")
UNKNOWN = "未核实"


def activity_status(facts):
    current_year = date.today().year
    for fact in facts:
        if fact["category"] != "相关业务活跃":
            continue
        event = re.match(r"^(\d{4})", fact["eventDate"])
        claim = fact["claim"]
        if (event and current_year - 2 <= int(event[1]) <= current_year
                and not re.search(r"已停业|已停产|注销|清算|未投产|无法确认|尚未证实|ceased operations|wound up", claim, re.I)):
            return "活跃"
    return "不活跃"


def contact_value(contacts, pattern):
    return next((c["channel"] for c in contacts if pattern.fullmatch(c["channel"])), UNKNOWN)


def company_row(dossier):
    deep = dossier.get("deepResearch")
    if deep is not None:
        address = "\n".join(item["address"] for item in deep["address"] if item.get("address"))
        primary, secondary = (deep["contacts"] + [{}, {}])[:2]
        score = deep.get("score")
        grade = ("C1" if score is None else "AA" if score >= 8 else
                 "A" if score >= 7 else "B" if score >= 4 else "C")
        urls = [s["url"] for s in deep["sources"] if s.get("url")]
        analysis = "\n".join(filter(None, [
            deep.get("analysis"),
            "公司或部门电话 " + deep["corporatePhone"] if deep.get("corporatePhone") else "",
            "副联系人 " + " · ".join(filter(None, (secondary.get("name"), secondary.get("role")))) if secondary else "",
            "补查 " + deep["attemptSummary"] if deep.get("attemptSummary") else "",
            "缺项 " + "、".join(deep["gaps"]) if deep.get("gaps") else "",
            "来源 " + " | ".join(dict.fromkeys(urls)) if urls else "",
        ]))
        return [grade, dossier["name"], address or UNKNOWN, deep.get("website") or UNKNOWN,
                deep.get("corporateEmail") or UNKNOWN, deep.get("employees") or UNKNOWN,
                deep.get("founded") or UNKNOWN, analysis, deep["activity"],
                primary.get("name") or UNKNOWN, primary.get("role") or UNKNOWN,
                primary.get("email") or UNKNOWN, primary.get("phone") or UNKNOWN,
                secondary.get("email") or UNKNOWN, secondary.get("phone") or UNKNOWN]
    facts = [f for f in dossier["facts"] if f["kind"] == "fact"]
    contacts = dossier["contacts"]
    people = {}
    for contact in contacts:
        if contact["kind"] == "person" and contact["name"].strip():
            people.setdefault(contact["name"].strip(), []).append(contact)
    ranked = sorted(people.items(), key=lambda entry: (
        not any(re.search(r"采购|设备|厂长|厂站|运营|procurement|equipment|plant|operation",
                          c["role"], re.I) for c in entry[1]),
        not any(EMAIL.fullmatch(c["channel"]) or PHONE.fullmatch(c["channel"]) for c in entry[1])))
    name, primary = ranked[0] if ranked else (UNKNOWN, [])
    secondary = ranked[1][1] if len(ranked) > 1 else []
    score = dossier["score"]
    grade = ("C1" if dossier["match"] != "matched" or score is None else
             "AA" if score >= 8 else "A" if score >= 7 else "B" if score >= 4 else "C")
    count = next((m.group(1) + "人" for f in facts
                  if (m := re.match(r"^员工人数\s*[:：]\s*([\d,，]+)\s*人", f["claim"]))), UNKNOWN)
    founded = next((m.group(1) for f in facts
                    if (m := re.match(r"^成立时间\s*[:：]\s*(\d{4}(?:-\d{2}(?:-\d{2})?)?)\b", f["claim"]))), UNKNOWN)
    shared = [c for c in contacts if c["kind"] != "person"]
    analysis = "\n".join(filter(None, [
        dossier["business"], dossier["fit"], dossier["size"], dossier["opportunity"],
        *[f["claim"] + ("（" + f["eventDate"] + "）" if f["eventDate"] else "")
          + " " + f["sourceUrl"] for f in facts if f["claim"].startswith(
              ("税务登记：", "主营产品与业务领域：", "核心人物：", "重大动态："))],
        ("开发建议（研判） " + dossier["suggestion"]) if dossier["suggestion"] else "",
        ("公司或部门电话 " + contact_value(shared, PHONE)) if any(PHONE.fullmatch(c["channel"]) for c in shared) else "",
        "来源 " + " | ".join(dict.fromkeys(f["sourceUrl"] for f in facts if f["sourceUrl"])) if facts else "",
    ]))
    return [grade, dossier["name"], "\n".join(a["address"] for a in dossier["addresses"]) or UNKNOWN,
            dossier["website"] or UNKNOWN, contact_value(shared, EMAIL), count, founded, analysis,
            activity_status(facts), name, primary[0]["role"] if primary else UNKNOWN,
            contact_value(primary, EMAIL), contact_value(primary, PHONE),
            contact_value(secondary, EMAIL), contact_value(secondary, PHONE)]


def sheet(workbook, title, rows):
    tab = workbook.create_sheet(title)
    tab.append(HEADERS)
    for row in rows:
        height = 96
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
    if "batches" in data:
        runs = [json.loads(path.read_text(encoding="utf-8-sig"))
                for batch in data["batches"] if batch.get("id")
                if (path := source.parent / (batch["id"] + ".json")).is_file()]
    else:
        runs = [data]
    excluded = set()
    candidates = []
    for run in runs:
        excluded.update(identity(e["message"].split("：", 1)[-1])
                        for e in run.get("events", []) if e["kind"] == "excluded")
        candidates.extend(run.get("run", {}).get("checkpoint", {}).get("discovery", {}).get("candidates", []))
    for candidate in candidates:
        if identity(candidate["name"]) in excluded:
            continue
        yield {"dossier": {"name": candidate["name"], "match": "pending", "score": None,
                           "addresses": [], "contacts": [], "facts": [],
                           "website": candidate["website"], "activity": "",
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
