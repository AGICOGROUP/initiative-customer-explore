import json
import runpy
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from openpyxl import load_workbook


MODULE = runpy.run_path(str(Path(__file__).resolve().parents[1] / "scripts/research-workbook.py"))
export = MODULE["export"]


class PlusExcelTest(unittest.TestCase):
    def test_same_dossier_reexports_and_a_missing_personal_channel_blocks_publication(self):
        page = "https://heat.example.test/team"
        people = []
        for name, role, email, phone in [
            ("Mira Stone", "Plant Manager", "mira@heat.example.test", "+45 12345678"),
            ("Ivo Schmidt", "Operations Director", "ivo@heat.example.test", "+45 23456789"),
        ]:
            channels = [dict(kind="person", name=name, role=role, channel=value, sourceUrl=page, status="已核实")
                        for value in (email, phone)]
            people.append(dict(name=name, role=role, sourceUrl=page, quote=f"Nord Heat Ltd · {name} · {role}",
                               channels=channels))
        contacts = [channel for person in people for channel in person["channels"]]
        contacts.append(dict(kind="general", name="", role="", channel="office@heat.example.test",
                             sourceUrl=page, status="已核实"))
        data = dict(run={"input": {"workflow": "customer-explore-plus"}, "id": "fresh-heat-run"},
                    coverageSummary="合格公司 1 家",
                    cards=[{"id": "fresh-heat-company", "dossier": dict(
                        name="Nord Heat Ltd", match="matched", country="丹麦", contacts=contacts,
                        keyContacts=dict(status="found", people=people), addresses=[], facts=[
                            dict(kind="fact", category="主营业务", claim="Nord Heat Ltd 运营区域供热厂",
                                 quote="Nord Heat Ltd operates a district heating plant", sourceUrl=page, eventDate="")
                        ])}])
        with tempfile.TemporaryDirectory() as folder:
            source = Path(folder, "snapshot.json")
            path = Path(folder, "result.xlsx")
            source.write_text(json.dumps(data), encoding="utf-8")
            export(source, path)
            book = load_workbook(path)
            try:
                sheet = book[MODULE["PROJECTS"]]
                expected = ("Mira Stone", "Plant Manager", "mira@heat.example.test", "+45 12345678",
                            "Ivo Schmidt", "Operations Director", "ivo@heat.example.test", "+45 23456789")
                self.assertEqual(tuple(cell.value for cell in sheet[5][13:21]), expected)
                self.assertEqual(sheet["V5"].value, "office@heat.example.test")
            finally:
                book.close()
            previous = path.read_bytes()

            def broken_readback(staged):
                workbook = load_workbook(staged)
                workbook[MODULE["PROJECTS"]]["P5"].value = None
                return workbook

            with patch.dict(export.__globals__, {"load_workbook": broken_readback}):
                with self.assertRaisesRegex(ValueError, "P5"):
                    export(source, path)
            self.assertEqual(path.read_bytes(), previous)
            self.assertEqual(list(Path(folder).glob("*.xlsx")), [path])
