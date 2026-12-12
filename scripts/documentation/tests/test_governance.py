"""Synthetic acceptance cases; no app startup, services, credentials or provider requests."""
import datetime
import json
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from common import Git, INDEX, INVENTORY, REGISTRY, SECTIONS, Invalid, dump, matches, registry
from detect_impact import detect
from generate_reference import inventory, scaffold
from quality import anchors, blocks, check_document, check_links, meaningful, unsafe_diagram
from validate import BASELINE, approved, validate
from check_drift import compare, normalize, FIELDS
from event_context import context


DOC = 'docs/modules/thing.md'
SOURCE = 'backend/routes/thing.py'


def complete_doc():
    result = '# Thing reference\n\n'
    for section in SECTIONS:
        result += '## ' + section + '\n\n'
        result += 'The handler checks the current account before reading its scoped records.\n\n'
        if section == 'Identity and scope':
            result += 'Evidence: source-verified at ' + 'a' * 40 + '.\n\n'
        if section == 'Implementation':
            result += '[Handler](../../backend/routes/thing.py)\n\n'
        if section == 'Architecture':
            result += '```mermaid\nflowchart TD\nClient --> Handler\n```\n\n'
            result += '```mermaid\nsequenceDiagram\nClient->>Handler: Read\n```\n\n'
    return result


class Repository(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.root = Path(self.tmp.name)
        self.git = Git(self.root)
        self.run_git('init', '-q')
        self.run_git('config', 'user.email', 'fixture@example.invalid')
        self.run_git('config', 'user.name', 'Fixture')
        self.write(SOURCE, 'def get_thing():\n    return 1\n')
        self.write(DOC, complete_doc())
        self.write(INDEX, '# Index\n\n[Thing](../modules/thing.md)\n')
        self.policy = {'schema_version': 1, 'discovery_roots': ['backend/routes'],
            'modules': [{'id':'thing','kind':'functional','source_globs':[SOURCE],
                         'canonical_doc':DOC,'dependencies':[],'owner':'@seantunley',
                         'required_sections':SECTIONS,'required_diagrams':['component','sequence'],'status':'accepted'}],
            'impact_rules': [{'id':'business','globs':[SOURCE],'required_docs':[DOC],'classification':'review_required'}],
            'non_material_paths':[]}
        self.write(REGISTRY, dump(self.policy))
        self.write(BASELINE, '{}\n')
        first = self.commit()
        self.write(INVENTORY, dump(inventory(self.git, first)))
        self.base = self.commit()

    def run_git(self, *args):
        return subprocess.check_output(['git', '-C', str(self.root), *args], stderr=subprocess.DEVNULL).decode().strip()

    def write(self, path, content):
        target = self.root / path
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_text(content)

    def commit(self):
        self.run_git('add', '.')
        self.run_git('commit', '-qm', 'fixture', '--allow-empty')
        return self.run_git('rev-parse', 'HEAD')

    def finish(self, classification='material', inventory_update=True, **overrides):
        intermediate = self.commit()
        if inventory_update:
            self.write(INVENTORY, dump(inventory(self.git, intermediate)))
            intermediate = self.commit()
        impact = detect(self.git, self.base, intermediate)
        value = {'schema_version':1,'base':self.base,'classification':classification,
                 'modules':impact['modules'], 'contracts':'The scoped request behavior changed; this declaration explains the revised contract.',
                 'documents':[p for p in impact['paths'] if p.endswith('.md') or p == REGISTRY],
                 'evidence':'Synthetic source fixtures exercise the check without calling any external system.',
                 'diagrams':'The existing handler boundary remains unchanged; the reviewer must confirm this statement.',
                 'candidates':{p:{'module':'thing','rationale':'This helper belongs to the existing thing read capability and adds no separate feature.'}
                               for p in impact['module_candidates']},
                 'exceptions':[], 'retirements':[], 'architectural_decision':False}
        value.update(overrides)
        self.write('docs/documentation-changes/1.json', dump(value))
        head = self.commit()
        return validate(self.git, self.base, head)

    def change(self):
        self.write(SOURCE, 'def get_thing():\n    return 2\n')

    def update_doc(self):
        self.write(DOC, complete_doc().replace('before reading its scoped records', 'before reading its scoped records and returning the revised response'))

    def test_DG01_missing_document(self):
        self.change()
        self.assertIn(DOC, self.finish()['missing_changes'])

    def test_DG02_date_only(self):
        self.change()
        self.write(DOC, complete_doc() + '\n2026-12-09\n')
        self.assertIn(DOC, self.finish()['missing_changes'])

    def test_DG03_compliant_existing(self):
        self.change()
        self.update_doc()
        self.assertEqual(self.finish()['errors'], [])

    def test_DG04_unknown_new_router(self):
        self.write('backend/routes/new.py', 'x = 1\n')
        report = self.finish()
        self.assertTrue(any('unmapped source' in e for e in report['errors']))

    def test_DG05_scaffold_fails(self):
        scaffold(self.root, 'new', [SOURCE])
        self.assertIn('placeholder', check_document((self.root/'docs/modules/new.md').read_text(), SECTIONS))

    def test_DG06_completed_new_module(self):
        self.write('backend/routes/new.py', 'def new():\n    return 2\n')
        self.write('docs/modules/new.md', complete_doc())
        new = dict(self.policy['modules'][0], id='new', source_globs=['backend/routes/new.py'], canonical_doc='docs/modules/new.md')
        self.policy['modules'].append(new)
        self.write(REGISTRY, dump(self.policy))
        self.write(INDEX, '# Index\n\n[Thing](../modules/thing.md)\n[New](../modules/new.md)\n\nThe new independent capability has its own reference.\n')
        result = self.finish(candidates={'backend/routes/new.py':{'module':'new','rationale':'This separate new capability receives a dedicated completed technical architecture document.'}})
        self.assertEqual(result['errors'], [])

    def test_DG07_helper_mapping(self):
        self.write('backend/routes/helper.py', 'x = 1\n')
        self.policy['modules'][0]['source_globs'].append('backend/routes/helper.py')
        self.write(REGISTRY, dump(self.policy))
        self.update_doc()
        self.assertEqual(self.finish()['errors'], [])

    def test_DG08_unknown_registry_key(self):
        self.policy['bypass'] = True
        self.write(REGISTRY, dump(self.policy))
        with self.assertRaises(Invalid):
            registry(self.git, self.commit())

    def test_DG09_rename_uses_both_paths(self):
        self.run_git('mv', SOURCE, 'backend/routes/renamed.py')
        report = detect(self.git, self.base, self.commit())
        self.assertIn(SOURCE, report['paths'])
        self.assertIn('backend/routes/renamed.py', report['unknown_paths'])
        self.assertIn(DOC, report['required_documents'])

    def test_DG10_missing_history(self):
        with self.assertRaises(Invalid):
            self.git.comparison('0'*40, self.base)

    def test_DG11_docs_only_non_material(self):
        self.update_doc()
        self.assertEqual(self.finish(classification='non_material')['errors'], [])

    def test_DG12_self_approval_and_blanket_exception(self):
        self.assertFalse(approved([{'state':'APPROVED','commit_id':'a'*40,'user':{'login':'seantunley'}}], 'a'*40, 'seantunley'))
        self.change()
        with self.assertRaises(Invalid):
            self.finish(exceptions=[{'document':DOC,'rule':'business','component':SOURCE,
                'expires':'2026-12-10','justification':'This explanation is specific but cannot waive a material change even with another name.'}])

    def test_DG13_missing_heading_and_na(self):
        self.assertIn('section:Testing', check_document('# Test\n', ['Testing']))
        self.assertIn('unsupported-section:Testing', check_document('# Test\n\n## Testing\n\nN/A', ['Testing']))
        self.assertNotIn('unsupported-section:Testing', check_document('# Test\n\n## Testing\n\nNot applicable because this file is a historical observation rather than an executable module.', ['Testing']))

    def test_DG14_links_and_case(self):
        errors = check_links(self.git, self.base, DOC, '[x](../../backend/routes/Thing.py) [y](#missing)')
        self.assertEqual(len(errors), 2)
        self.assertEqual(check_links(self.git, self.base, DOC, '[x](#architecture)'), [])

    def test_DG15_unsafe_mermaid(self):
        self.assertTrue(unsafe_diagram('flowchart TD\nclick A callback'))
        with self.assertRaises(Invalid):
            blocks('```mermaid\nflowchart TD\nA --> B')

    def test_DG17_inventory_drift_and_reproducibility(self):
        self.write(SOURCE, 'import os\nx = os.getenv("NEW_SETTING", "safe")\n')
        self.update_doc()
        report = self.finish(inventory_update=False)
        self.assertIn(SOURCE, report['contract_changes'])
        self.assertFalse(any('inventory drift' in e for e in report['errors']))
        self.assertEqual(inventory(self.git, report['head']), inventory(self.git, report['head']))

    def test_DG18_remove_rule_does_not_remove_impact(self):
        self.change()
        self.policy['modules'][0]['source_globs'] = ['backend/unrelated.py']
        self.policy['impact_rules'] = []
        self.write(REGISTRY, dump(self.policy))
        self.assertIn(DOC, self.finish()['missing_changes'])

    def test_DG19_docs_only_broken_links(self):
        self.write(DOC, complete_doc() + '\n[Broken](missing.md)\n')
        self.assertTrue(any('link-missing' in e for e in self.finish()['errors']))

    def test_DG25_no_overwrite(self):
        scaffold(self.root, 'new', [SOURCE])
        with self.assertRaises(FileExistsError):
            scaffold(self.root, 'new', [SOURCE])

    def test_DG26_unusual_filename_and_traversal(self):
        name = 'backend/routes/space name;$literal.py'
        self.write(name, 'x = 1\n')
        self.assertIn(name, detect(self.git, self.base, self.commit())['paths'])
        with self.assertRaises(Invalid):
            self.git.read(self.base, '../outside')
        (self.root/'docs/link.md').symlink_to('/etc/passwd')
        with self.assertRaises(Invalid):
            self.git.read(self.commit(), 'docs/link.md')

    def test_baseline_cannot_expand(self):
        self.write(BASELINE, dump({DOC:['section:Testing']}))
        self.assertTrue(any('baseline cannot expand' in e for e in self.finish()['errors']))

    def test_new_module_cannot_receive_baseline(self):
        new = dict(self.policy['modules'][0], id='new', source_globs=['backend/new.py'], status='baseline')
        self.policy['modules'].append(new)
        self.write(REGISTRY, dump(self.policy))
        result = self.finish()
        self.assertTrue(any('new module cannot inherit' in e for e in result['errors']))

    def test_baseline_ledger_cannot_be_deleted(self):
        (self.root / BASELINE).unlink()
        result = self.finish(retirements=[BASELINE])
        self.assertTrue(any('baseline ledger cannot be deleted' in e for e in result['errors']))

    def test_accepted_module_cannot_downgrade_quality_policy(self):
        self.policy['modules'][0]['status'] = 'baseline'
        self.policy['modules'][0]['required_sections'] = []
        self.write(REGISTRY, dump(self.policy))
        self.write(DOC, '# Thing\n\nA deliberately thin replacement with missing required sections.\n')
        result = self.finish()
        self.assertTrue(any('cannot regress' in e for e in result['errors']))
        self.assertTrue(any('section:Testing' in e for e in result['errors']))

    def test_routine_exception_fails_across_events_even_with_approval(self):
        from validate import exception_docs
        item = {'document':DOC,'rule':'business','component':SOURCE,'expires':'2026-12-10',
                'justification':'This component change has no documented runtime effects but exceptions are disabled.'}
        value = {'classification':'review_required','exceptions':[item]}
        review = [{'state':'APPROVED','commit_id':'a'*40,'user':{'login':'seantunley'}}]
        for reviews in ([], review):
            with self.assertRaisesRegex(Invalid, 'routine exceptions disabled'):
                exception_docs(value, {}, reviews, 'author', datetime.date(2026,12,9))

    def test_docs_only_without_declaration_still_checked(self):
        self.update_doc()
        head = self.commit()
        self.assertEqual(validate(self.git, self.base, head)['errors'], [])
        self.write(DOC, complete_doc() + '\n[Broken](missing.md)\n')
        head = self.commit()
        self.assertTrue(any('link-missing' in e for e in validate(self.git, self.base, head)['errors']))

    def test_mapped_source_without_declaration_requires_real_docs(self):
        self.change()
        report = validate(self.git, self.base, self.commit())
        self.assertIn(DOC, report['missing_changes'])
        self.update_doc()
        self.assertEqual(validate(self.git, self.base, self.commit())['errors'], [])

    def test_declaration_survives_base_advancement(self):
        historical = self.base
        self.write('docs/independent.md', '# Independent\n\nAn unrelated documentation change.\n')
        self.base = self.commit()
        self.change()
        self.update_doc()
        result = self.finish(base=historical)
        self.assertEqual(result['errors'], [])

    def test_no_diagram_render_for_unchanged_document(self):
        self.write('docs/independent.md', '# Independent\n\nAn unrelated documentation change.\n')
        report = validate(self.git, self.base, self.commit())
        self.assertEqual(report['diagrams'], [])

    def test_material_rule_cannot_be_misclassified(self):
        self.policy['impact_rules'][0]['classification'] = 'material'
        self.write(REGISTRY, dump(self.policy))
        self.change()
        self.update_doc()
        result = self.finish(classification='non_material')
        self.assertTrue(any('material impact rule' in e for e in result['errors']))

    def test_promotion_requires_evidence_and_substantive_document(self):
        self.policy['modules'][0]['status'] = 'baseline'
        self.write(REGISTRY, dump(self.policy))
        self.base = self.commit()
        self.policy['modules'][0]['status'] = 'accepted'
        self.write(REGISTRY, dump(self.policy))
        self.update_doc()
        result = self.finish()
        self.assertTrue(any('acceptance records' in e for e in result['errors']))

    def test_promotion_with_source_evidence(self):
        self.policy['modules'][0]['status'] = 'baseline'
        self.write(REGISTRY, dump(self.policy))
        self.base = self.commit()
        self.policy['modules'][0]['status'] = 'accepted'
        self.write(REGISTRY, dump(self.policy))
        self.update_doc()
        result = self.finish(acceptance={'thing':{'source_sha':self.base,
            'review_scope':'Inspected the scoped handler and each documented data access boundary.',
            'test_evidence':'Synthetic fixture verifies policy promotion and current source documentation.',
            'remaining_unknowns':'Actual runtime and independent semantic reviewer evidence remain separate.'}})
        self.assertEqual(result['errors'], [])

    def test_remediation_queue_groups_baseline_and_stable_marker(self):
        from remediation import plan, issue_body
        self.policy['modules'][0]['status'] = 'baseline'
        self.write(REGISTRY, dump(self.policy))
        head = self.commit()
        queue = plan(self.git, head)
        self.assertEqual(len(queue), 1)
        self.assertEqual(queue[0]['source_paths'], [SOURCE])
        self.assertEqual(queue, plan(self.git, head))
        self.assertIn(queue[0]['id'], issue_body(queue[0]))
        self.assertIn('independent', issue_body(queue[0]))

    def test_config_fallback_change_is_detected(self):
        self.write(SOURCE, 'import os\nLIMIT = int(os.environ.get("LIMIT") or 10)\n')
        first = self.commit()
        self.write(SOURCE, 'import os\nLIMIT = int(os.environ.get("LIMIT") or 20)\n')
        second = self.commit()
        self.assertNotEqual(inventory(self.git, first), inventory(self.git, second))

    def test_bracket_route_filename_is_literal(self):
        path = 'mobile/app/[id].tsx'
        self.write(path, 'export default function Page() {}\n')
        head = self.commit()
        self.assertTrue(self.git.read(head, path))
        self.assertTrue(matches(path, path))
        self.assertFalse(matches('mobile/app/i.tsx', path))

    def test_parenthesized_and_encoded_markdown_paths(self):
        self.write('mobile/app/(app)/[id].tsx', 'export default function Page() {}\n')
        head = self.commit()
        for target in ['../../mobile/app/(app)/[id].tsx', '../../mobile/app/%28app%29/%5Bid%5D.tsx']:
            self.assertEqual(check_links(self.git, head, DOC, '[Route]('+target+')'), [])

    def test_deleted_source_needs_retirement(self):
        (self.root / SOURCE).unlink()
        self.assertTrue(any('retirement' in e for e in self.finish()['errors']))


class Utilities(unittest.TestCase):
    def test_glob_boundaries(self):
        self.assertFalse(matches('backend/core/deeper/file.py', 'backend/core/*.py'))
        self.assertTrue(matches('backend/core/deeper/file.py', 'backend/core/**'))
        with self.assertRaises(Invalid):
            matches('anything', '**')

    def test_meaningful_change(self):
        self.assertFalse(meaningful('## Implementation\nText.\n## Revision history\nOld', '## Implementation\nText.\n## Revision history\nNew'))
        self.assertFalse(meaningful('## Implementation\n[old](a.md)', '## Implementation\n[new](b.md)'))
        self.assertTrue(meaningful('## Implementation\nReturns 200.', '## Implementation\nReturns 409.'))

    def test_duplicate_anchors(self):
        self.assertEqual(anchors('# Same\n## Same\n'), {'same','same-1'})

    def test_event_contexts(self):
        a, b = 'a'*40, 'b'*40
        self.assertEqual(context({'before':a,'after':b},'push')[:2], (a,b))
        self.assertEqual(context({'merge_group':{'base_sha':a,'head_sha':b}},'merge_group')[:2], (a,b))
        self.assertEqual(context({'inputs':{'base':a,'head':b}},'workflow_dispatch')[:2], (a,b))
        self.assertEqual(context({'pull_request':{'base':{'sha':a},'head':{'sha':b},'user':{'login':'author'}}},'pull_request'), (a,b,'author'))
        with self.assertRaises(Invalid):
            context({},'pull_request_target')

    def test_DG20_aggregate_rejects_skipped(self):
        workflow = Path(__file__).resolve().parents[3] / '.github/workflows/documentation.yml'
        text = workflow.read_text()
        self.assertIn('if: ${{ always() }}', text)
        self.assertIn('test "$RESULT" = success', text)
        self.assertNotIn('continue-on-error', text)
        self.assertNotIn('pull_request_target:', text)


class Drift(unittest.TestCase):
    def complete(self):
        out = {}
        for provider, fields in FIELDS.items():
            values = {}
            for key, kind in fields.items():
                values[key] = sorted(kind)[0] if isinstance(kind,set) else {'sha':'a'*40,'date':'2026-12-09','bool':False,'count':1,'percent':100}[kind]
            out[provider] = {'status':'observed','observed_at':'2026-12-09','fields':values}
        return out

    def test_DG21_drift(self):
        previous, current = self.complete(), self.complete()
        current['railway']['fields']['replicas'] = 2
        result = compare(previous,current,today=datetime.date(2026,12,9))
        self.assertEqual(sum(f['status']=='drift' for f in result['findings']),1)

    def test_DG22_missing_is_not_healthy_or_deleted(self):
        for status in ['403','404','timeout','unavailable','partial']:
            result = compare(self.complete(), {'r2':{'status':status}}, today=datetime.date(2026,12,9))
            self.assertFalse(result['healthy'])
            self.assertNotIn('deleted',dump(result))

    def test_DG23_secret_injection(self):
        payload = self.complete()
        payload['r2']['fields']['secret'] = 'PRIVATE_SECRET'
        payload['r2']['fields']['jurisdiction'] = 'PRIVATE_SECRET'
        payload['r2']['observed_at'] = 'PRIVATE_SECRET'
        payload['unexpected'] = {'pii':'PRIVATE_SECRET'}
        self.assertNotIn('PRIVATE_SECRET',dump(normalize(payload)))
        self.assertNotIn('PRIVATE_SECRET',dump(compare({},payload)))

    def test_DG24_fingerprint_stable_and_resolution_fresh(self):
        data = self.complete()
        first = compare({},data,today=datetime.date(2026,12,9))
        second = compare({},data,today=datetime.date(2026,12,9))
        self.assertEqual(first, second)
        self.assertTrue(compare(data,data,today=datetime.date(2026,12,9))['healthy'])
        self.assertFalse(compare(data,data,today=datetime.date(2026,12,30))['healthy'])


if __name__ == '__main__':
    unittest.main()
