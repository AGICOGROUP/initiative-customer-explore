import unittest
from pathlib import Path
from runpy import run_path


SCRIPT = run_path(str(Path(__file__).resolve().parents[1] / "scripts/verify_morocco_coverage.py"))
BASELINE = SCRIPT["json_read"](SCRIPT["MOROCCO_BASELINE"])
COVERAGE = SCRIPT["morocco_coverage"]


class MoroccoCoverageTest(unittest.TestCase):
    def test_approved_names_pass_even_with_pending_and_extras(self):
        rows = [(subject["name"], "pending") for subject in BASELINE]
        rows[0] = ("LafargeHolcim Maroc", "pending")
        rows[2] = ("Ciments de l’Atlas – CIMAT", "pending")
        rows[3] = ("Asment de Temara", "pending")
        rows.append(("CIMSUD", "matched"))

        result = COVERAGE(rows, BASELINE)
        self.assertTrue(result["passed"])
        self.assertEqual(result["covered"], 13)
        self.assertEqual(result["subjects"][0]["hits"][0]["system_match"], "pending")
        self.assertEqual(result["extra_names"], ["CIMSUD"])

    def test_duplicates_and_near_names_do_not_replace_subsidiary(self):
        rows = [(subject["name"], "matched") for subject in BASELINE
                if subject["name"] != "Lafarge Ciments Sahara"]
        rows.extend([("LafargeHolcim Maroc", "matched"), ("Lafarge Ciments Sahara Distribution", "matched")])

        result = COVERAGE(rows, BASELINE)
        self.assertFalse(result["passed"])
        self.assertEqual(result["rows"], 14)
        self.assertEqual(result["covered"], 12)
        self.assertEqual(result["missing"], ["Lafarge Ciments Sahara"])
        self.assertEqual(len(result["subjects"][0]["hits"]), 2)
