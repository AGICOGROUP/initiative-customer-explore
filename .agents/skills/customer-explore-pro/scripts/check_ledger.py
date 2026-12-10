"""Read-only structural verification of a cement-site ledger. Standard library only."""
import argparse
from collections import Counter
import csv
import json
from pathlib import Path
from urllib.parse import urlparse

REQUIRED = (
    'site_id', 'operator_id', 'scope', 'process', 'grade', 'site_evidence_url',
    'contact_name', 'direct_email', 'direct_phone', 'route', 'contact_evidence', 'contact_gap',
)
SCOPES = {'network','idle','project','excluded'}
PROD = {'integrated','clinker','grinding'}
PROCESSES = PROD | {'terminal','unknown'}
GRADES = {'AA','A1','A2','B1','B2','C1'}
ROUTES = {'direct','corporate','group','profile','missing'}

def check(rows):
    errors, counts, seen, grades, operators, directs = [], Counter(), set(), {}, set(), set()
    for idx, raw in enumerate(rows, 2):
        r = {key: (raw.get(key) or '').strip() for key in REQUIRED}
        sid, oid, scope, process = (r[k] for k in ('site_id','operator_id','scope','process'))
        def flag(reason):
            errors.append(f'row {idx} ({sid or "no site id"}): {reason}')
        key, operator = sid.casefold(), oid.casefold()
        if not key:
            flag('missing_site_id')
        if key in seen:
            flag('duplicate_site')
        seen.add(key)
        if scope not in SCOPES:
            flag('invalid_scope')
        else:
            counts[scope] += 1
        if process not in PROCESSES:
            flag('invalid_process')
        grade, route = r['grade'], r['route']
        if grade and grade not in GRADES:
            flag('invalid_grade')
        if operator and grade:
            if operator in grades and grades[operator] != grade:
                flag('inconsistent_operator_grade')
            grades[operator] = grade
        if route not in ROUTES:
            flag('invalid_contact_route')
        direct = bool(r['direct_email'] or r['direct_phone'])
        if direct and (route != 'direct' or not r['contact_name']):
            flag('direct_contact_route_or_name')
        if direct and not r['contact_evidence']:
            flag('missing_direct_contact_evidence')
        if route == 'direct' and not direct:
            flag('direct_route_without_value')
        if scope == 'network':
            if not operator:
                flag('missing_network_operator')
            else:
                operators.add(operator)
            if not grade:
                flag('missing_network_grade')
            counts[process] += 1
            if process not in PROD:
                flag('network_process_not_confirmed_production')
            url = urlparse(r['site_evidence_url'])
            if url.scheme not in ('http','https') or not url.netloc:
                flag('missing_or_invalid_site_evidence_url')
            if not direct and not r['contact_gap']:
                flag('missing_contact_gap')
            if operator and direct and route == 'direct' and r['contact_name'] and r['contact_evidence']:
                directs.add(operator)
    result = {
        'network_sites': counts['network'],
        'network_operators': len(operators),
        'primary_direct_operators': len(directs),
        'integrated': counts['integrated'], 'clinker': counts['clinker'], 'grinding': counts['grinding'],
        'idle': counts['idle'], 'project': counts['project'], 'excluded': counts['excluded'],
    }
    return errors, result

def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('ledger', type=Path, help='UTF-8 CSV after mapping workbook columns')
    args = parser.parse_args()
    with args.ledger.open(encoding='utf-8-sig', newline='') as file:
        reader = csv.DictReader(file)
        missing = sorted(set(REQUIRED) - set(reader.fieldnames or []))
        if missing:
            parser.error('Missing columns: ' + ', '.join(missing))
        errors, counts = check(reader)
    print(json.dumps({'counts': counts, 'errors': errors}, ensure_ascii=False, indent=2))
    return 1 if errors else 0

if __name__ == '__main__':
    raise SystemExit(main())
