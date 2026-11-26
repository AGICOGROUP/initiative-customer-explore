import json
import runpy
import subprocess
import sys
import tempfile
import unittest
from datetime import date
from pathlib import Path

from openpyxl import load_workbook


EXPORT = Path(__file__).resolve().parents[1] / "scripts/research-excel.py"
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
                headers, one, two, unresolved = book["客户清单"].values
            finally:
                book.close()
        self.assertEqual(list(headers), HEADERS)
        self.assertEqual(len(one), 15)
        self.assertEqual(unresolved[:2], ("C1", "Unresearched Concrete"))
        self.assertEqual([one[i] for i in (0, 3, 4, 8, 9, 10, 11, 12, 13, 14)],
                         ["A", "未核实", "sales@example.test", "活跃", "Ivo Costa", "Director", "ivo@example.test", "未核实", "未核实", "未核实"])
        self.assertIn("子代理报告已读 0/1 · 执行器下载正文 1/1", one[7])
        self.assertIn("Lara Neves", one[7])
        for item in ("人员及职位待核实 Rui Lopes", "联系渠道待核实 Mia Torres", "候选官网（归属待核实） https://pending.test",
                     site + "/directory", site + "/contacts", "专项事务渠道 Finance", "fiscal@example.test"):
            self.assertIn(item, one[7])
        self.assertEqual([two[i] for i in (4, 8, 9, 10, 11, 12, 13)], ["未核实", "不活跃", "ERICA ALVES", "Administrador", "erica@example.test", "未核实", "未核实"])


if __name__ == "__main__":
    unittest.main()
