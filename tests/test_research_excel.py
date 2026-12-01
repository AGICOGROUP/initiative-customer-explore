import json
import runpy
import subprocess
import sys
import tempfile
import unittest
from datetime import date
from pathlib import Path

from openpyxl import load_workbook


EXPORT = Path(__file__).resolve().parents[1] / "scripts/research-workbook.py"
HEADERS = runpy.run_path(str(EXPORT))["HEADERS"]


class ResearchExportTest(unittest.TestCase):
    def test_verified_fields_pending_leads_and_legacy_project(self):
        site = "https://example.test"
        def contact(name, role, channel, kind):
            return dict(name=name, role=role, channel=channel, kind=kind, sourceUrl=site + "/contacts", status="公开")

        def fact(category, claim, quote):
            return dict(category=category, claim=claim, quote=quote, kind="fact", sourceUrl=site + "/facts",
                        eventDate=date.today().isoformat())

        company = dict(name="Luna Precast", match="matched", score=7, addresses=[], website="", business="预制构件",
                       fit="", size="", opportunity="", suggestion="", aliases=[], facts=[], contacts=[])
        lead = contact("Mia Torres", "采购", "mia@pending.test", "person")
        first = {**company, "candidateName": "Luna, original candidate (Serra)",
                 "people": [dict(name="Lara Neves", role="Plant Manager", sourceUrl=site + "/team", quote="Lara Neves, Plant Manager")],
                 "sourceReviews": [dict(url=site, outcome="blocked", detail="读取受限", checkedByExecutor=True)],
                 "contacts": [contact("Finance", "财务", "fiscal@example.test", "department"),
                              contact("Sales", "销售", "sales@example.test", "department"),
                              contact("Ivo Costa", "Director", "ivo@example.test", "person")],
                 "facts": [fact("项目与采购角色", "项目向客户供货", "Luna Precast supplied bridge segments.")],
                 "unverifiedPeople": [dict(name="Rui Lopes", role="Owner", sourceUrl=site + "/directory", quote="Rui Lopes")],
                 "unverifiedContacts": [lead],
                 "unverifiedWebsite": dict(url="https://pending.test", sourceUrl=site + "/directory", reason="主体待核")}
        second = {**company, "name": "Ceres Concrete",
                  "contacts": [contact("Accountant", "财务", "office@accountant.test", "department"),
                               contact("Érica  Alves", "Director", "erica@example.test", "person"),
                               contact("Former Seller", "历史联系销售", "old@example.test", "person")],
                  "facts": [fact("联系渠道", "核心人物：Érica Alves 被列为管理人。", "ERICA ALVES - Administrador - 03/05/2020"),
                            fact("联系渠道", "核心人物：Zara Lima 为厂长。", "Central Office - Plant Manager"),
                            fact("相关业务活跃", "税务登记为有效", "Active registration"),
                            fact("项目与采购角色", "报道桥梁供货", "Luna Precast supplied materials for Ceres Concrete.")]}
        with tempfile.TemporaryDirectory() as folder:
            snapshot = Path(folder, "fresh.json")
            candidates = [{"name": name, "website": "", "reason": "测试线索"}
                          for name in (first["candidateName"], "Name used before exclusion", "Unresearched Concrete")]
            snapshot.write_text(json.dumps({
                "cards": [{"dossier": first}, {"dossier": second}],
                "run": {"checkpoint": {"discovery": {"candidates": candidates}}},
                "events": [{"kind": "excluded", "message": "筛除候选：Canonical company name",
                            "payload": {"candidateName": "Name used before exclusion"}}],
            }), encoding="utf-8")
            subprocess.run([sys.executable, str(EXPORT), str(snapshot)], check=True)
            book = load_workbook(snapshot.with_suffix(".xlsx"), read_only=True)
            try:
                self.assertEqual(book.sheetnames, ["项目与采购线索", "评分和阅读说明"])
                headers, *rows = book["项目与采购线索"].iter_rows(min_row=4, values_only=True)
                two, one, unresolved = rows
            finally:
                book.close()
        self.assertEqual(list(headers), HEADERS + [f"证据 {i}" for i in range(1, 17)])
        self.assertEqual(len(one), 37)
        self.assertEqual(unresolved[1], "Unresearched Concrete")
        self.assertEqual(unresolved[2], "装机或潜在需求")
        self.assertTrue(all(value is None for value in unresolved[21:]))
        self.assertEqual([one[i] for i in (4, 5, 9, 11, 19, 20)],
                         ["未评", "A", "活跃\n" + date.today().isoformat(), "未核实", "未评", "未评"])
        self.assertIn("Lara Neves", one[13])
        self.assertIn("Ivo Costa · ivo@example.test", one[15])
        self.assertIn("sales@example.test", one[16])
        self.assertIn("专项事务 · Finance", one[16])
        self.assertNotIn("sales@example.test", one[15])
        self.assertIn("工作渠道线索待核 · Mia Torres", one[15])
        self.assertNotIn("联系渠道待核实 Mia Torres", one[17])
        for item in ("人员及职位待核实 Rui Lopes", "候选官网（归属待核实） https://pending.test"):
            self.assertIn(item, one[17])
        self.assertTrue(any(value and "具名直联" in value and "企业或部门渠道" in value for value in one[21:]))
        self.assertEqual(two[9], "不活跃")
        self.assertIn("ERICA ALVES · Administrador", two[14])
        self.assertIn("ERICA ALVES · erica@example.test", two[15])
        self.assertNotIn("old@example.test", two[15])
        self.assertIn("联系渠道待核实 Former Seller", two[17])

    def test_exact_template_and_company_id_reconciliation(self):
        stub = {"name": "=IF(1,2,3)", "country": "土耳其", "match": "matched", "score": 8}
        url = "https://example.test/source?q=" + "a" * 800
        signal = {"stage": "permit", "location": "Site West", "equipment": "Plant",
                  "eventDate": "2026-11-10", "quote": "source", "sourceUrl": url}
        project = {**stub, "city": "Ankara", "projectSignals": [signal],
                   "purchaseAssessment": {"score": 6, "category": "project", "focus": signal}}
        long_url = "https://example.test/installation?q=" + "🌍" * 35000
        second = {**stub, "city": "İzmir", "score": 5,
                  "projectSignals": [{**signal, "stage": "installed", "sourceUrl": long_url},
                                     *[{**signal, "sourceUrl": f"https://example.test/part-{i:02d}"} for i in range(17)],
                                     {**signal, "sourceUrl": "https://example.test/text?u=" + "x" * 3000}],
                  "purchaseAssessment": {"score": 3, "category": "observation"}}
        excluded_source = "https://example.test/excluded"
        ignored = {**stub, "name": "Excluded Company", "match": "excluded", "score": None,
                   "unverifiedWebsite": {"sourceUrl": excluded_source}}
        with tempfile.TemporaryDirectory() as folder:
            snapshot = Path(folder, "new.json")
            snapshot.write_text(json.dumps({"deliverySnapshot": True, "cards": [
                {"id": "one", "dossier": project}, {"id": "one", "dossier": project}, {"id": "two", "dossier": second},
            ], "events": [{"kind": "excluded", "payload": {"dossier": ignored}}]}), encoding="utf-8")
            subprocess.run([sys.executable, str(EXPORT), str(snapshot)], check=True)
            book = load_workbook(snapshot.with_suffix(".xlsx"))
            try:
                main, notes = book.worksheets
                self.assertEqual([main.freeze_panes, main.auto_filter.ref], ["A5", "A4:AQ7"])
                self.assertEqual([c.value for c in main[4]], HEADERS + [f"证据 {i}" for i in range(1, 20)] +
                                 [f"超长网址片段 {i}" for i in range(1, 4)])
                self.assertEqual([main["B5"].data_type, main["E5"].value], ["s", 6])
                self.assertEqual(main["B5"].value, main["B6"].value)
                self.assertNotEqual(main["A5"].value, main["A6"].value)
                self.assertEqual([main[f"C{r}"].value for r in (5, 6, 7)],
                                 ["项目级需求信号", "装机或潜在需求", "暂缓或排除"])
                self.assertEqual(main["V5"].value, "项目 · 许可或环评")
                self.assertEqual(main["V5"].hyperlink.target, url)
                self.assertEqual({c.font.sz for c in main[5]}, {14})
                self.assertEqual(main["V6"].font.sz, 14)
                self.assertEqual(main["B4"].font.sz, 10)
                self.assertEqual(notes["B5"].font.sz, 10)
                self.assertGreater(main.row_dimensions[5].height, 32)
                self.assertEqual(main["V6"].hyperlink.location, "'项目与采购线索'!AO6")
                self.assertEqual("".join(main[f"{column}6"].value for column in ("AO", "AP", "AQ")), long_url)
                self.assertEqual(main["AM6"].hyperlink.target, "https://example.test/part-16")
                self.assertEqual(main["AN6"].value.splitlines()[-1], "https://example.test/text?u=" + "x" * 3000)
                self.assertEqual(main["V7"].hyperlink.target, excluded_source)
                self.assertIn("入表 3 家", main["A3"].value)
                self.assertIn("交付 3 家", notes["B6"].value)
            finally:
                book.close()

    def test_evidence_scores_leave_conflicted_subject_unscored(self):
        score = runpy.run_path(str(EXPORT))["evidence_scores"]
        facts = [{"category": name, "quote": name, "sourceUrl": "https://example.test/about"}
                 for name in ("主体与地点", "业务与设备场景", "体量与设施")]
        sites = [{"stage": "installed", "location": "Plot 19", "eventDate": "2026-11-21",
                  "sourceUrl": "https://registry.test/record"}]
        value, confidence = score({}, facts, sites, sites[0], "observation", None)
        self.assertEqual((value[0], confidence[0]), (25, 70))
        self.assertNotIn("开放供货窗口", value[1])
        conflict = {"gaps": [{"status": "信息冲突", "category": "主体与地点"}]}
        value, confidence = score(conflict, facts, sites, {}, "observation", None)
        self.assertEqual((value[0], confidence[0]), ("未评", "未评"))

    def test_field_notes_keep_first_round_detail_when_second_round_missing(self):
        gap_notes = runpy.run_path(str(EXPORT))["field_gap_notes"]
        self.assertEqual(list(gap_notes({"fieldAudit": [{
            "field": "现任职位", "status": "有线索待核实",
            "first": {"outcome": "来源受限", "detail": "公司名录仅列历史岗位"},
            "second": {"outcome": "未完成", "detail": "该轮未回传"},
        }]})), ["现任职位 · 有线索待核实 · 公司名录仅列历史岗位"])

    def test_current_project_rating_reads_persisted_grade_and_scores(self):
        row_for = runpy.run_path(str(EXPORT))["company_row"]
        base = {"name": "Fresh Concrete", "match": "matched", "score": 8}
        assessed = {**base, "projectRating": {
            "version": 1, "grade": "A", "value": 83, "confidence": 68,
            "valueReason": "设备动作明确", "confidenceReason": "同一项目原件",
        }, "purchaseAssessment": {"score": 7, "category": "project"}}
        columns = row_for(assessed, "FRESH-1", date.today())[0]
        self.assertEqual((columns[4], columns[18], columns[19]), ("A", 83, 68))
        self.assertIn("设备动作明确", columns[5])
        assessed["projectRating"].update(grade="未评级", value=None, confidence=None)
        assessed["purchaseAssessment"]["category"] = "observation"
        columns = row_for(assessed, "FRESH-1", date.today())[0]
        self.assertEqual((columns[4], columns[18], columns[19]), ("未评级", "未评", "未评"))

    def test_disclosed_commercial_results_count_without_a_contact_or_ownership_guess(self):
        score = runpy.run_path(str(EXPORT))["evidence_scores"]
        company = {"name": "Cobalt Precast Limited", "aliases": ["Cobalt Precast"]}
        identity = {"category": "主体与地点", "quote": "Cobalt Precast Limited", "sourceUrl": "https://cobalt.test/legal"}
        result = {"category": "相关业务活跃", "eventDate": "2026-09-30",
                  "quote": "RMC volumes increased to 130,000 cubic metres",
                  "sourceUrl": "https://exchange.test/announcement/cobalt-precast-financial-results"}
        check = lambda fact: score(company, [identity, fact], [], {}, "observation", None, date(2026, 11, 27))[1][0]
        self.assertEqual(check(result), 40)
        self.assertEqual(check({**result, "quote": "Forecast: RMC volumes increased to 130,000"}), "未评")
        self.assertEqual(check({**result, "sourceUrl": "https://exchange.test/announcement/another-company"}), "未评")

    def test_project_score_treats_issuer_filing_as_same_chain_and_requires_same_package(self):
        score = runpy.run_path(str(EXPORT))["evidence_scores"]
        company = {"website": "https://example.test/"}
        focus = {"stage": "permit", "location": "Plot 8", "scope": "whole_plant",
                 "projectId": "P8", "equipment": "Ready Mix Concrete Plant", "eventDate": "2026-10-20",
                 "sourceUrl": "https://example.test/legal", "quote": "We received a production permit for our Ready Mix Concrete Plant"}
        filing = {**focus, "sourceUrl": "https://www.kap.org.tr/tr/api/BildirimPdf/1"}
        other_site = {**focus, "sourceUrl": "https://agency.gov.in/permit", "location": "Plot 19"}
        authority = {**other_site, "location": focus["location"]}
        check = lambda sites: score(company, [], sites, focus, "project", None, date(2026, 11, 27))
        (value, _), (single, _) = check([focus, filing])
        self.assertEqual((value, single), (40, 53))
        self.assertEqual(check([focus, filing, other_site])[1][0], single)
        self.assertEqual(check([focus, filing, authority])[1][0], single)
        original = {**authority, "quote": "The regulator approved the operator's site plan for the batching facility"}
        self.assertEqual(check([focus, filing, original])[1][0], 60)


if __name__ == "__main__":
    unittest.main()
