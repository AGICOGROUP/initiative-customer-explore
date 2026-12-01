import json
import subprocess
import sys
from collections import Counter
from pathlib import Path
from openpyxl import load_workbook


def read_json(path):
    return json.loads(path.read_text(encoding="utf-8-sig"))


def main():
    folder = Path(sys.argv[1])
    output = Path(sys.argv[2])
    queue = read_json(folder / "queue.json")
    ids = {item["id"] for item in queue}
    if len(ids) != len(queue):
        raise ValueError("深查队列存在重复的企业编号")
    missing = [item for item in queue if not (folder / "results" / f'{item["id"]}.json').is_file()]
    if missing:
        raise ValueError("还有 %d 家未提交深查结果" % len(missing))
    cards = []
    for item in queue:
        research = read_json(folder / "results" / f'{item["id"]}.json')
        if research["id"] != item["id"] or not research["attemptSummary"].strip():
            raise ValueError(f'深查记录 {item["id"]} 缺少可核对的执行信息')
        if research["activity"] not in ("活跃", "不活跃"):
            raise ValueError(f'深查记录 {item["id"]} 的活跃状态无效')
        if research["activity"] == "活跃" and not research["sources"]:
            raise ValueError(f'深查记录 {item["id"]} 的活跃状态缺少依据')
        dossier = {**item["original"], "deepResearch": research}
        cards.append({"dossier": dossier, **({"id": item["companyId"]} if item.get("companyId") else {})})
    output.write_text(json.dumps({"cards": cards}, ensure_ascii=False, indent=2), encoding="utf-8")
    subprocess.run([sys.executable, str(Path(__file__).with_name("research-workbook.py")), str(output)], check=True)
    workbook = load_workbook(output.with_suffix(".xlsx"), read_only=True)
    try:
        names = Counter(row[1] for row in workbook["项目与采购线索"].iter_rows(min_row=5, values_only=True))
        expected = Counter(item["original"]["name"] for item in queue)
        if names.keys() != expected.keys() or any(names[name] > expected[name] for name in names):
            raise ValueError("工作簿的公司名单与任务队列不一致")
    finally:
        workbook.close()


if __name__ == "__main__":
    main()
