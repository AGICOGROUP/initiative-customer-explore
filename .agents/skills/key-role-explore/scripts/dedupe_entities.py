#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""key-role-explore · 阶段1 去重

读取 xlsx/csv/json 名单，按「经营主体（法人）」去重，输出 worklist + 去重报告。

用法:
    python dedupe_entities.py <input.xlsx|.csv|.json> [-o out_dir] [--country MA] [--industry CEM]
输出:
    <out_dir>/worklist.json   供子代理分批使用的输入
    <out_dir>/dedupe_report.json  合并明细（谁被并到谁）
"""
import argparse, csv, json, os, re, sys, unicodedata

LEGAL_SUFFIX = re.compile(
    r'\b(S\.?A\.?R\.?L\.?\s*A\.?U\.?|S\.?A\.?R\.?L\.?|S\.?A\.?S\.?|S\.?N\.?C\.?|S\.?A\.?|G\.?I\.?E\.?)\b',
    re.I)
COMPANY_HEADERS = ('经营主体', '公司', '企业', '客户', 'company', 'legal entity', 'entity', 'société', 'societe')
SITE_HEADERS = ('厂址', '项目名', 'site', 'plant', 'usine')


def norm(s: str) -> str:
    s = unicodedata.normalize('NFKD', str(s))
    s = ''.join(c for c in s if not unicodedata.combining(c))
    s = LEGAL_SUFFIX.sub(' ', s)
    s = re.sub(r'[^\w\u4e00-\u9fff]+', ' ', s)
    return re.sub(r'\s+', ' ', s).strip().lower()


def read_rows(path):
    ext = os.path.splitext(path)[1].lower()
    if ext == '.json':
        data = json.load(open(path, encoding='utf-8'))
        if isinstance(data, dict):
            data = data.get('items') or data.get('companies') or []
        return [{'company_name': d.get('company_name') or d.get('name'), 'country': d.get('country')} for d in data]
    if ext == '.csv':
        with open(path, encoding='utf-8-sig') as f:
            return list(csv.DictReader(f))
    from openpyxl import load_workbook
    wb = load_workbook(path, data_only=True)
    ws = wb.worksheets[0]
    # 找表头行（前 30 行里非空单元格最多的一行）
    best, best_n = None, 0
    for r in range(1, min(30, ws.max_row) + 1):
        n = sum(1 for c in ws[r] if c.value not in (None, ''))
        if n > best_n:
            best, best_n = r, n
    header = [str(c.value).strip() if c.value is not None else '' for c in ws[best]]
    out = []
    for r in range(best + 1, ws.max_row + 1):
        row = {}
        for j, h in enumerate(header):
            if h:
                row[h] = ws.cell(row=r, column=j + 1).value
        if any(v not in (None, '') for v in row.values()):
            out.append(row)
    return out


def pick_company_col(rows):
    if not rows:
        return None
    keys = list(rows[0].keys())
    for kw in COMPANY_HEADERS:
        for k in keys:
            if kw.lower() in str(k).lower():
                return k
    # 回退：取非纯数字、平均长度最长的一列
    best, best_len = keys[0], 0
    for k in keys:
        vals = [str(r.get(k)) for r in rows if r.get(k)]
        if not vals:
            continue
        avg = sum(len(v) for v in vals) / len(vals)
        if avg > best_len:
            best, best_len = k, avg
    return best


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('input')
    ap.add_argument('-o', '--out', default='.')
    ap.add_argument('--country', default='MA')
    ap.add_argument('--industry', default='CEM')
    a = ap.parse_args()

    rows = read_rows(a.input)
    col = pick_company_col(rows)
    if not col:
        sys.exit('无法识别公司列')

    groups, merges, skipped = {}, [], []
    for i, r in enumerate(rows):
        raw = r.get(col)
        if not raw or not str(raw).strip():
            skipped.append({'row': i + 1, 'reason': '公司名为空'})
            continue
        name = str(raw).strip()
        key = norm(name)
        if not key:
            skipped.append({'row': i + 1, 'reason': '规范化后为空', 'raw': name})
            continue
        groups.setdefault(key, {'canonical': name, 'aliases': [], 'rows': []})
        g = groups[key]
        if name not in g['aliases']:
            g['aliases'].append(name)
        g['rows'].append(i + 1)

    worklist, report = [], []
    for idx, (key, g) in enumerate(groups.items()):
        eid = f"{a.country}-{a.industry}-{idx + 1:03d}"
        worklist.append({
            'input_index': idx,
            'entity_id': eid,
            'company_name': g['canonical'],
            'name_variants': [x for x in g['aliases'] if x != g['canonical']],
            'country': a.country,
            'source_rows': g['rows'],
        })
        report.append({'entity_id': eid, 'canonical': g['canonical'],
                       'aliases': g['aliases'], 'rows': g['rows'],
                       'merged_count': len(g['rows'])})

    os.makedirs(a.out, exist_ok=True)
    json.dump(worklist, open(os.path.join(a.out, 'worklist.json'), 'w', encoding='utf-8'),
              ensure_ascii=False, indent=2)
    summary = {
        'input': os.path.abspath(a.input),
        'original_rows': len(rows),
        'unique_entities': len(worklist),
        'skipped': skipped,
        'merges': report,
    }
    json.dump(summary, open(os.path.join(a.out, 'dedupe_report.json'), 'w', encoding='utf-8'),
              ensure_ascii=False, indent=2)

    print(f"原始行: {len(rows)}  →  唯一主体: {len(worklist)}  (合并 {len(rows)-len(worklist)-len(skipped)} 行)")
    for s in skipped:
        print(f"  ! 跳过 行{s['row']}: {s['reason']}")
    print(f"输出: {os.path.join(a.out,'worklist.json')}  {os.path.join(a.out,'dedupe_report.json')}")


if __name__ == '__main__':
    main()
