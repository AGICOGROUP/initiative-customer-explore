"""Read-only Moroccan cement discovery acceptance checks."""
from argparse import ArgumentParser
from hashlib import sha256
import json
from pathlib import Path
import unicodedata

from openpyxl import load_workbook


MOROCCO_BASELINE = Path(__file__).resolve().parents[1] / "tests/fixtures/morocco-13.json"


def json_read(path):
    return json.loads(path.read_text(encoding="utf-8-sig"))


def workbook_rows(path):
    book = load_workbook(path, read_only=False, data_only=True)
    try:
        assert book.sheetnames == ["项目与采购线索", "评分和阅读说明"], path
        return list(book.worksheets[0].iter_rows(min_row=4))
    finally:
        book.close()


def name_key(name):
    letters = unicodedata.normalize("NFKD", name.casefold())
    folded = "".join(char if char.isalnum() else " " for char in letters
                     if not unicodedata.combining(char))
    return " ".join(folded.split())


def read_morocco_names(path):
    if path.suffix.lower() == ".xlsx":
        headers, *rows = workbook_rows(path)
        column = next(i for i, cell in enumerate(headers) if cell.value == "企业 / 法定名")
        return [(str(row[column].value), None) for row in rows if row[column].value]
    if path.suffix.lower() == ".json":
        return [(card["dossier"]["name"], card["dossier"].get("match"))
                for card in json_read(path)["cards"]]
    if path.suffix.lower() == ".txt":
        return [(name.strip(), None) for name in path.read_text(encoding="utf-8-sig").splitlines()
                if name.strip()]
    raise ValueError(f"需要正式 XLSX、cards.json 或照片逐行抄名的 UTF-8 TXT。{path}")


def morocco_coverage(rows, baseline):
    if len(baseline) != 13:
        raise ValueError("摩洛哥基准应含 13 个独立主体")
    matched = {}
    names = {}
    for subject in baseline:
        canonical = subject["name"]
        matched[canonical] = []
        for alias in [canonical, *subject["aliases"]]:
            key = name_key(alias)
            if not key or names.setdefault(key, canonical) != canonical:
                raise ValueError(f"基准别名有冲突。{alias}")

    extra = {}
    for name, status in rows:
        key = name_key(name)
        if key in names:
            matched[names[key]].append({"name": name, "system_match": status})
        else:
            extra.setdefault(key, name)
    missing = [name for name, hits in matched.items() if not hits]
    return {
        "rows": len(rows),
        "covered": len(baseline) - len(missing),
        "total": len(baseline),
        "passed": not missing,
        "missing": missing,
        "subjects": [
            {**subject, "found": bool(matched[subject["name"]]), "hits": matched[subject["name"]]}
            for subject in baseline
        ],
        "extra_names": list(extra.values()),
    }


def audit_morocco(paths):
    baseline = json_read(MOROCCO_BASELINE)
    reports = []
    for path in paths:
        rows = read_morocco_names(path)
        status_source = path if path.suffix.lower() == ".json" else None
        sibling = path.with_name("cards.json")
        if path.name == "customers.xlsx" and sibling.is_file():
            # Report the corresponding snapshot's states separately, using displayed names.
            card_statuses = {}
            for name, status in read_morocco_names(sibling):
                card_statuses.setdefault(name_key(name), set())
                if status:
                    card_statuses[name_key(name)].add(status)
            rows = [(name, " / ".join(sorted(card_statuses.get(name_key(name), ()))) or None)
                    for name, _ in rows]
            status_source = sibling
        reports.append({
            "input": str(path.resolve()),
            "sha256": sha256(path.read_bytes()).hexdigest(),
            "status_source": str(status_source.resolve()) if status_source else None,
            **morocco_coverage(rows, baseline),
        })
    print(json.dumps(reports, ensure_ascii=False, indent=2))
    return 0 if all(report["passed"] for report in reports) else 1


if __name__ == "__main__":
    parser = ArgumentParser(description=__doc__)
    parser.add_argument("inputs", type=Path, nargs="+",
                        help="正式 Excel、cards.json 或逐行抄录的照片名称 TXT")
    raise SystemExit(audit_morocco(parser.parse_args().inputs))
