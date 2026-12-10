import unittest
from check_ledger import check, REQUIRED

def rec(site='A', operator='OP1', **changes):
    row = dict.fromkeys(REQUIRED, '')
    row.update(site_id=site, operator_id=operator, scope='network',
               process='grinding', grade='B1',
               site_evidence_url='https://example.com/factory',
               contact_name='Example Manager', route='corporate',
               contact_gap='Company switchboard only')
    row.update(changes)
    return row

class LedgerTests(unittest.TestCase):
    def test_same_operator_two_sites_and_project_excluded(self):
        a = rec()
        b = rec('B')
        p = rec('C', 'OP2', scope='project', process='unknown', grade='C1')
        errors, counts = check([a,b,p])
        self.assertEqual(errors, [])
        self.assertEqual((counts['network_sites'], counts['network_operators'], counts['project']), (2,1,1))
        self.assertEqual(counts['primary_direct_operators'], 0)

    def test_switchboard_not_direct(self):
        bad = rec(direct_phone='+212 500 000 000',contact_evidence='Company footer')
        self.assertTrue(any('direct_contact_route' in x for x in check([bad])[0]))

    def test_direct_evidence_and_gaps(self):
        r = rec(route='direct', direct_email='m@example.com', contact_evidence='Official named directory', contact_gap='')
        err,counts=check([r])
        self.assertEqual(err,[])
        self.assertEqual(counts['primary_direct_operators'],1)
        r['contact_evidence']=''
        self.assertTrue(any('direct_contact_evidence' in x for x in check([r])[0]))

    def test_duplicate_invalid_technology_and_grade(self):
        bad = rec(process='terminal', grade='AA')
        errors,_ = check([rec(),bad])
        for token in ('duplicate_site', 'network_process', 'inconsistent_operator_grade'):
            self.assertTrue(any(token in x for x in errors), token)

    def test_project_legal_identity_not_forced(self):
        p = rec('P','',scope='project',process='unknown',grade='',route='missing',contact_name='',site_evidence_url='')
        errors,counts=check([p])
        self.assertEqual(errors, [])
        self.assertEqual(counts['network_operators'],0)

if __name__ == '__main__':
    unittest.main()
