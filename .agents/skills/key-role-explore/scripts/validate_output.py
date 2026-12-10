#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""key-role-explore · 阶段3 硬校验

用法:
    python validate_output.py output.json [--schema references/schema.json] [--strict]
退出码: 0 通过 / 1 有错误

--strict 额外要求：每家公司至少有 1 位 contact（项目公司可豁免 status=project）。
"""
import argparse, json, re, sys

RE_ICE = re.compile(r'^\d{15}$')
RE_PHONE = re.compile(r'^\+\d{9,15}$')
RE_EMAIL = re.compile(r'^[^\s@*]+@[^\s@*]+\.[A-Za-z]{2,}$')
RE_RC = re.compile(r'^\d{1,8}$')

STATUS = {'operating', 'project', 'historical', 'unknown'}
ETYPE = {'SA', 'SARL', 'SARL_AU', 'SAS', 'SNC', 'GIE', 'unknown'}
KIND = {'direct', 'role', 'routing', 'generic'}
ROLE = {'procurement_director', 'procurement_staff', 'plant_manager', 'ceo', 'industrial_director',
        'logistics_director', 'commercial_director', 'cfo', 'legal_representative', 'board_member', 'other'}
DEPT = {'management', 'procurement', 'industrial', 'logistics', 'commercial', 'finance', 'legal', 'other'}
CONF = {'high', 'medium', 'low'}
GRADE = {'AA', 'A1', 'A2', 'B1', 'B2', 'C1'}
REQ = ['input_index', 'company_name', 'country', 'status', 'entity_type', 'website',
       'address', 'rating', 'contacts', 'company_profile', 'gaps', 'sources']


def grade_of(total):
    if total >= 90: return 'AA'
    if total >= 80: return 'A1'
    if total >= 70: return 'A2'
    if total >= 60: return 'B1'
    if total >= 45: return 'B2'
    return 'C1'


def check(data, strict=False):
    errs, warns = [], []
    if not isinstance(data, list):
        return ['顶层必须是数组'], warns

    for i, c in enumerate(data):
        tag = c.get('company_name') or f'#{i}'
        for k in REQ:
            if k not in c:
                errs.append(f'[{tag}] 缺字段 {k}')
        if not isinstance(c.get('input_index'), int):
            errs.append(f'[{tag}] input_index 必须为整数')
        if c.get('country') and not re.match(r'^[A-Z]{2}$', str(c['country'])):
            errs.append(f'[{tag}] country 必须是 ISO2 大写')
        if c.get('status') not in STATUS:
            errs.append(f'[{tag}] status 非法: {c.get("status")}')
        if c.get('entity_type') not in ETYPE:
            errs.append(f'[{tag}] entity_type 非法: {c.get("entity_type")}')

        addr = c.get('address') or {}
        if not isinstance(addr, dict) or not addr.get('full'):
            errs.append(f'[{tag}] address.full 为空')
        elif addr.get('country') and not re.match(r'^[A-Z]{2}$', str(addr['country'])):
            errs.append(f'[{tag}] address.country 非 ISO2')

        reg = c.get('registration') or {}
        if reg:
            ice = reg.get('ice')
            if ice and not RE_ICE.match(str(ice)):
                errs.append(f'[{tag}] ICE 非 15 位: {ice}')
            rc = reg.get('rc')
            if rc and not RE_RC.match(str(rc)):
                warns.append(f'[{tag}] RC 格式可疑: {rc}')

        # rating
        r = c.get('rating') or {}
        bd = r.get('breakdown') or {}
        try:
            total = float(r.get('total'))
            s = sum(float(bd.get(x, 0)) for x in ('scale', 'age', 'disclosure', 'evidence'))
            if abs(total - s) > 0.01:
                errs.append(f'[{tag}] rating 四维加总 {s} ≠ total {total}')
            if r.get('grade') != grade_of(total):
                errs.append(f'[{tag}] grade {r.get("grade")} 与 total {total} 不符（应为 {grade_of(total)}）')
        except (TypeError, ValueError):
            errs.append(f'[{tag}] rating.total / breakdown 非数值')

        # profile
        prof = c.get('company_profile') or ''
        if not (20 <= len(prof) <= 600):
            warns.append(f'[{tag}] company_profile 长度 {len(prof)}，建议 50–200 字')

        srcs = c.get('sources') or []
        if not srcs:
            errs.append(f'[{tag}] sources 为空')
        for s in srcs:
            if not str(s).startswith('http'):
                errs.append(f'[{tag}] sources 含非 URL: {s}')

        # contacts
        names = []
        for ct in c.get('contacts') or []:
            cid = ct.get('name') or '?'
            names.append(str(cid).strip().lower())
            for k in ('rank', 'name', 'title_raw', 'role_normalized', 'contact_method_kind',
                      'verified', 'confidence', 'source_url', 'phone', 'email'):
                if k not in ct:
                    errs.append(f'[{tag}/{cid}] contact 缺字段 {k}')
            if ct.get('role_normalized') not in ROLE:
                errs.append(f'[{tag}/{cid}] role_normalized 非法')
            if ct.get('department') and ct['department'] not in DEPT:
                errs.append(f'[{tag}/{cid}] department 非法')
            if ct.get('confidence') not in CONF:
                errs.append(f'[{tag}/{cid}] confidence 非法')
            if ct.get('contact_method_kind') not in KIND:
                errs.append(f'[{tag}/{cid}] contact_method_kind 非法')
            ph, em = ct.get('phone'), ct.get('email')
            if not ph and not em:
                errs.append(f'[{tag}/{cid}] phone 与 email 同时为空 —— 不可联系的姓名不得进 contacts')
            if ph and not RE_PHONE.match(str(ph)):
                errs.append(f'[{tag}/{cid}] phone 非 E.164: {ph}')
            if em:
                if not RE_EMAIL.match(str(em)):
                    errs.append(f'[{tag}/{cid}] email 非法或掩码: {em}')
                if str(em) not in srcs and not any(str(em) in str(x) for x in srcs):
                    warns.append(f'[{tag}/{cid}] email 未在 sources 中出现，请确认来源')
            if ct.get('contact_method_kind') == 'routing' and not ct.get('routing_instruction'):
                errs.append(f'[{tag}/{cid}] kind=routing 但无 routing_instruction')
            su = ct.get('source_url')
            if su and str(su) not in srcs and not any(str(su)[:60] in str(x) for x in srcs):
                warns.append(f'[{tag}/{cid}] source_url 未列入 sources[]')
        if len(set(names)) != len(names):
            errs.append(f'[{tag}] contacts 内有重复姓名')

        if strict and c.get('status') == 'operating' and not (c.get('contacts') or []):
            errs.append(f'[{tag}] 在产公司无联系人（--strict）')

    # 全局去重
    keys = [(c.get('company_name') or '').strip().lower() for c in data]
    dup = {k for k in keys if keys.count(k) > 1 and k}
    if dup:
        errs.append(f'存在重复公司: {sorted(dup)}')

    return errs, warns


def check_contact_fill(data):
    """The workbench owns the company dossier, rating and spreadsheet layout."""
    if not isinstance(data, list) or not 1 <= len(data) <= 8:
        return False
    seen = set()
    for company in data:
        if not isinstance(company, dict):
            return False
        key = company.get('company_id')
        row = company.get('input_index')
        sources = company.get('sources')
        contacts = company.get('contacts')
        leads = company.get('named_leads')
        if not isinstance(key, str) or not key or key in seen or type(row) is not int:
            return False
        if not isinstance(sources, list) or not all(isinstance(url, str) and url.startswith(('https://', 'http://')) for url in sources):
            return False
        if not isinstance(contacts, list) or not isinstance(leads, list) or len(contacts) + len(leads) > 2:
            return False
        seen.add(key)
        web = company.get('website')
        mail = company.get('company_email')
        if web and (not isinstance(web, dict) or not str(web.get('value') or '').startswith(('https://', 'http://'))):
            return False
        if mail and (not isinstance(mail, dict) or not RE_EMAIL.fullmatch(str(mail.get('value') or '')) or
                     re.search(r'xxx|[*•]', str(mail.get('value') or ''), re.I)):
            return False
        names = set()
        for item in contacts + leads:
            if not isinstance(item, dict):
                return False
            name = str(item.get('name') or '').strip().casefold()
            if not name or name in names or not item.get('title_raw') or item.get('source_url') not in sources:
                return False
            names.add(name)
        for item in contacts:
            phone, email = item.get('phone'), item.get('email')
            kind = item.get('contact_method_kind')
            if kind not in KIND or (not phone and not email) or (kind == 'routing' and not item.get('routing_instruction')):
                return False
            if phone and (not isinstance(phone, dict) or not RE_PHONE.fullmatch(str(phone.get('value') or ''))):
                return False
            if email and (not isinstance(email, dict) or not RE_EMAIL.fullmatch(str(email.get('value') or '')) or
                          re.search(r'xxx|[*•]', str(email.get('value') or ''), re.I)):
                return False
    return True


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('input')
    ap.add_argument('--strict', action='store_true')
    ap.add_argument('--contacts-only', action='store_true')
    ap.add_argument('--contacts-self-check', action='store_true')
    a = ap.parse_args()
    if a.contacts_self_check:
        sys.exit(0 if not check_contact_fill([]) else 1)
    if a.contacts_only:
        try:
            data = json.loads(sys.stdin.buffer.read().decode('utf-8')) if a.input == '-' else json.load(open(a.input, encoding='utf-8'))
            valid = check_contact_fill(data)
        except (ValueError, TypeError, OSError):
            valid = False
        print('PASS key-role-explore contacts' if valid else 'FAIL key-role-explore contacts')
        sys.exit(0 if valid else 1)
    data = json.load(open(a.input, encoding='utf-8'))
    errs, warns = check(data, a.strict)
    n = len(data) if isinstance(data, list) else 0
    nct = sum(len(c.get('contacts') or []) for c in data) if isinstance(data, list) else 0
    nok = sum(1 for c in data for ct in (c.get('contacts') or []) if ct.get('phone') or ct.get('email')) if isinstance(data, list) else 0

    if warns:
        print(f'WARN {len(warns)} 条')
        for w in warns[:30]:
            print('  ~', w)
    if errs:
        print(f'FAIL  {a.input}  ({len(errs)} 处错误)')
        for e in errs[:50]:
            print('  -', e)
        sys.exit(1)
    print(f'PASS  {a.input}')
    print(f'  公司 {n} 家 ｜ 联系人 {nct} 位 ｜ 有联系方式 {nok} 位')


if __name__ == '__main__':
    main()
