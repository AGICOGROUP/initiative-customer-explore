#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""key-role-explore · 阶段4 回填 Excel

用法:
    python merge_to_xlsx.py <original.xlsx> <output.json> [-o enriched.xlsx]

行为:
  - 不覆盖原文件，另存 _enriched.xlsx
  - 主表右侧追加联系人与画像列（按公司名模糊匹配回填）
  - 新建「主体档案」sheet：一家一行，全字段
  - 新建「变更说明」sheet：去重口径、方法、待核项
"""
import argparse, json, os, re, shutil, unicodedata
from openpyxl import load_workbook
from openpyxl.styles import Font, PatternFill, Alignment, Border, Side

LEGAL = re.compile(r'\b(S\.?A\.?R\.?L\.?\s*A\.?U\.?|S\.?A\.?R\.?L\.?|S\.?A\.?S\.?|S\.?N\.?C\.?|S\.?A\.?|G\.?I\.?E\.?)\b', re.I)
HEADERS = ('经营主体', '公司', '企业', '客户', 'company', 'entity', 'société', 'societe')


def norm(s):
    s = unicodedata.normalize('NFKD', str(s or ''))
    s = ''.join(c for c in s if not unicodedata.combining(c))
    s = LEGAL.sub(' ', s)
    s = re.sub(r'[（(].*?[)）]', ' ', s)          # 去括号补充说明
    s = re.sub(r'[^\w\u4e00-\u9fff]+', ' ', s)
    return re.sub(r'\s+', ' ', s).strip().lower()


def find_company_col(ws):
    header_row = None
    best, best_n = None, 0
    for r in range(1, min(30, ws.max_row) + 1):
        n = sum(1 for c in ws[r] if c.value not in (None, ''))
        if n > best_n:
            best, best_n, header_row = n, n, r
    for j in range(1, ws.max_column + 1):
        h = str(ws.cell(row=header_row, column=j).value or '')
        for kw in HEADERS:
            if kw.lower() in h.lower():
                return header_row, j
    return header_row, 3


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('xlsx')
    ap.add_argument('json')
    ap.add_argument('-o', '--out')
    a = ap.parse_args()
    out = a.out or os.path.splitext(a.xlsx)[0] + '_enriched.xlsx'
    shutil.copyfile(a.xlsx, out)

    data = json.load(open(a.json, encoding='utf-8'))
    wb = load_workbook(out)
    ws = wb.worksheets[0]
    hrow, ccol = find_company_col(ws)

    # 建索引
    idx = {}
    for d in data:
        for k in [d.get('company_name'), d.get('legal_name')] + list(d.get('name_variants') or []):
            n = norm(k)
            if n:
                idx.setdefault(n, d)

    def match(name):
        n = norm(name)
        if n in idx:
            return idx[n]
        for k, v in idx.items():
            if n and (n in k or k in n) and abs(len(n) - len(k)) < 12:
                return v
        return None

    thin = Side(style='thin', color='BFBFBF')
    bd = Border(left=thin, right=thin, top=thin, bottom=thin)
    hfill = PatternFill('solid', fgColor='1F4E78')
    hfont = Font(bold=True, color='FFFFFF', size=10)
    cf = Font(size=10)
    wrap = Alignment(wrap_text=True, vertical='top')

    base = ws.max_column
    newcols = ['去重主体代码', '法定名称', '关键联系人', '职位', '电话（含转接）', '邮箱', '联系类型',
               '转接话术', '职位标准化', '评级', '企业画像', '风险', '核验来源']
    for i, t in enumerate(newcols):
        c = ws.cell(row=hrow, column=base + 1 + i, value=t)
        c.font = hfont; c.fill = hfill; c.border = bd
        c.alignment = Alignment(wrap_text=True, vertical='center', horizontal='center')
        ws.column_dimensions[c.column_letter].width = [12, 40, 22, 30, 26, 34, 12, 40, 22, 10, 70, 40, 50][i]

    hit = 0
    for r in range(hrow + 1, ws.max_row + 1):
        name = ws.cell(row=r, column=ccol).value
        d = match(name)
        if not d:
            continue
        hit += 1
        cts = d.get('contacts') or []
        c0 = cts[0] if cts else {}
        vals = [d.get('entity_id'), d.get('legal_name'), c0.get('name'), c0.get('title_raw'),
                c0.get('phone'), c0.get('email'), c0.get('contact_method_kind'),
                c0.get('routing_instruction'),
                c0.get('role_normalized') or c0.get('title_zh'),
                f"{d.get('rating',{}).get('grade','')} {d.get('rating',{}).get('total','')}".strip(),
                d.get('company_profile'), '；'.join(d.get('risks') or []),
                '\n'.join((d.get('sources') or [])[:3])]
        for i, v in enumerate(vals):
            c = ws.cell(row=r, column=base + 1 + i, value=v)
            c.font = cf; c.alignment = wrap; c.border = bd

    # 主体档案
    if '主体档案' in wb.sheetnames:
        del wb['主体档案']
    ws2 = wb.create_sheet('主体档案')
    cols = ['主体代码', '公司', '法定名称', '国家', '状态', '类型', '集团/股东', 'RC', 'ICE', '资本(MAD)',
            '官网', '地址', '公司邮箱', '总机', '关键联系人', '职位', '电话', '邮箱', '联系类型',
            '转接话术', '评级', '总分', '企业画像', '风险', '缺口', '来源']
    for j, h in enumerate(cols, 1):
        c = ws2.cell(row=1, column=j, value=h)
        c.font = hfont; c.fill = hfill; c.border = bd
        c.alignment = Alignment(wrap_text=True, vertical='center', horizontal='center')
    for i, d in enumerate(data, 2):
        c0 = (d.get('contacts') or [{}])[0]
        reg = d.get('registration') or {}
        addr = d.get('address') or {}
        vals = [d.get('entity_id'), d.get('company_name'), d.get('legal_name'), d.get('country'),
                d.get('status'), d.get('entity_type'), d.get('group'), reg.get('rc'), reg.get('ice'),
                reg.get('capital_mad'), d.get('website'), addr.get('full'), d.get('company_email'),
                d.get('switchboard'), c0.get('name'), c0.get('title_raw'), c0.get('phone'), c0.get('email'),
                c0.get('contact_method_kind'), c0.get('routing_instruction'),
                (d.get('rating') or {}).get('grade'), (d.get('rating') or {}).get('total'),
                d.get('company_profile'), '；'.join(d.get('risks') or []),
                '；'.join(d.get('gaps') or []), '\n'.join((d.get('sources') or [])[:3])]
        for j, v in enumerate(vals, 1):
            c = ws2.cell(row=i, column=j, value=v)
            c.font = cf; c.alignment = wrap; c.border = bd
    for j, w in enumerate([10, 34, 44, 8, 10, 10, 26, 12, 20, 14, 30, 50, 30, 22, 20, 30, 24, 32, 10, 40, 8, 8, 70, 40, 40, 50], 1):
        ws2.column_dimensions[ws2.cell(row=1, column=j).column_letter].width = w
    ws2.freeze_panes = 'C2'

    # 变更说明
    if '变更说明' in wb.sheetnames:
        del wb['变更说明']
    ws3 = wb.create_sheet('变更说明')
    notes = [
        ['项目', '内容'],
        ['生成工具', 'key-role-explore skill'],
        ['去重口径', '按「经营主体（法人）」去重；同一法人多厂址只出一行，厂址在 plant_sites'],
        ['新增列', '主表右侧「去重主体代码…核验来源」共 13 列；未覆盖原表已有数据'],
        ['匹配方式', f'按公司名模糊匹配，本次命中 {hit} 行'],
        ['联系类型', 'direct=个人直联｜role=角色信箱｜routing=总机转接｜generic=公司通用'],
        ['校验', 'scripts/validate_output.py 全量通过后才回填'],
        ['待核', '见「主体档案」缺口列；冲突项需人工确认'],
    ]
    for i, row in enumerate(notes, 1):
        for j, v in enumerate(row, 1):
            c = ws3.cell(row=i, column=j, value=v)
            c.font = hfont if i == 1 else cf
            c.fill = hfill if i == 1 else PatternFill()
            c.alignment = wrap; c.border = bd
    ws3.column_dimensions['A'].width = 18
    ws3.column_dimensions['B'].width = 100

    wb.save(out)
    print(f'SAVED {out}')
    print(f'主表回填 {hit} 行 ｜ 主体档案 {len(data)} 行')


if __name__ == '__main__':
    main()
