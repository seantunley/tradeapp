"""Synthetic path-map and documentation acceptance cases; no application or provider calls."""
import datetime
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from common import Git, INDEX, REGISTRY, NON_SOURCE, SECTIONS, Invalid, dump, matches, registry
from detect_impact import detect
from generate_reference import inventory, scaffold
from quality import anchors, blocks, check_document, check_links, meaningful, unsafe_diagram
from validate import BASELINE, validate
from check_drift import compare, normalize, FIELDS
from event_context import context

DOC = "docs/modules/thing.md"
SOURCE = "backend/routes/thing.py"
OLD_DOC = "docs/architecture/old.md"


def complete_doc(source=SOURCE):
    text = "# Thing reference\n\n"
    for section in SECTIONS:
        text += "## " + section + "\n\nThe handler checks the current account before reading its scoped records.\n\n"
        if section == "Identity and scope":
            text += "Evidence: source-verified at " + "a" * 40 + ".\n\n"
        if section == "Implementation":
            text += "[Handler](../../" + source + ")\n\n"
        if section == "Architecture":
            text += "```mermaid\nflowchart TD\nClient --> Handler\n```\n\n"
            text += "```mermaid\nsequenceDiagram\nClient->>Handler: Read\n```\n\n"
    return text


class Repository(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.root = Path(self.tmp.name)
        self.git = Git(self.root)
        self.run_git("init", "-q")
        self.run_git("config", "user.email", "fixture@example.invalid")
        self.run_git("config", "user.name", "Fixture")
        self.write(SOURCE, "def get_thing():\n    return 1\n")
        self.write(DOC, complete_doc())
        self.write(OLD_DOC, "# Historical reference\n\nOlder source summary.\n")
        self.write(INDEX, "# Index\n\n[Thing](../modules/thing.md)\n[Old](old.md)\n")
        self.policy = {"schema_version": 2, "modules": [
            {"id": "thing", "globs": [SOURCE], "doc": DOC}]}
        self.write(REGISTRY, dump(self.policy))
        self.write(NON_SOURCE, dump({"globs": ["backend/tests_docstore/**", "mobile/__tests__/**"],
                                     "paths": []}))
        self.write(BASELINE, "{}\n")
        self.base = self.commit()

    def run_git(self, *args):
        return subprocess.check_output(["git", "-C", str(self.root), *args], stderr=subprocess.DEVNULL).decode().strip()

    def write(self, path, content):
        target = self.root / path
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_text(content, encoding="utf-8", newline="\n")

    def commit(self):
        self.run_git("add", ".")
        self.run_git("commit", "-qm", "fixture", "--allow-empty")
        return self.run_git("rev-parse", "HEAD")

    def finish(self):
        return validate(self.git, self.base, self.commit())

    def change(self):
        self.write(SOURCE, "def get_thing():\n    return 2\n")

    def update_doc(self, source=SOURCE):
        self.write(DOC, complete_doc(source).replace("before reading its scoped records",
                                                     "before reading scoped records and returning the revised response"))

    def test_missing_document(self):
        self.change()
        self.assertIn(DOC, self.finish()["missing_changes"])

    def test_date_only_is_not_substantive(self):
        self.change()
        self.write(DOC, complete_doc() + "\n2026-12-12\n")
        self.assertIn(DOC, self.finish()["missing_changes"])

    def test_mapped_change_passes_without_form(self):
        self.change()
        self.update_doc()
        result = self.finish()
        self.assertEqual(result["errors"], [])
        self.assertFalse(any("documentation-changes/" in p for p in result["paths"]))

    def test_unknown_new_router(self):
        self.write("backend/routes/new.py", "x = 1\n")
        self.assertIn("backend/routes/new.py", self.finish()["unknown_paths"])

    def test_cross_cutting_wildcard_is_not_new_module_ownership(self):
        self.policy["modules"][0]["globs"].append("backend/routes/*.py")
        self.write(REGISTRY, dump(self.policy))
        self.base = self.commit()
        self.write("backend/routes/new.py", "x = 1\n")
        self.update_doc()
        self.assertIn("backend/routes/new.py", self.finish()["unknown_paths"])

    def test_scaffold_fails(self):
        scaffold(self.root, "new", [SOURCE])
        self.assertIn("placeholder", check_document((self.root / "docs/modules/new.md").read_text(), SECTIONS))

    def add_module(self, complete=True):
        source, doc = "backend/routes/new.py", "docs/modules/new.md"
        self.write(source, "def new():\n    return 2\n")
        self.write(doc, complete_doc(source) if complete else "# New\n\nIncomplete.\n")
        self.policy["modules"].append({"id":"new", "globs":[source], "doc":doc})
        self.write(REGISTRY, dump(self.policy))
        self.write(INDEX, "# Index\n\n[Thing](../modules/thing.md)\n[New](../modules/new.md)\n[Old](old.md)\n")
        return source, doc

    def test_completed_new_module_no_declaration(self):
        self.add_module()
        self.assertEqual(self.finish()["errors"], [])

    def test_short_new_module_passes_without_template_or_diagrams(self):
        _, doc = self.add_module(complete=False)
        result = self.finish()
        self.assertEqual(result["errors"], [])
        self.assertIn("section:Testing", result["baseline_debt"][doc])

    def test_new_module_title_required(self):
        _, doc = self.add_module(complete=False)
        self.write(doc, "A module without a title.\n")
        self.assertIn("title", self.finish()["quality"][doc])

    def test_new_module_links_required_to_be_valid(self):
        _, doc = self.add_module(complete=False)
        self.write(doc, "# New\n\n[Broken](missing.md)\n")
        self.assertIn("link-missing:missing.md", self.finish()["quality"][doc])

    def test_new_module_filename_matches_id(self):
        _, doc = self.add_module(complete=False)
        self.policy["modules"][-1]["id"] = "different-id"
        self.write(REGISTRY, dump(self.policy))
        self.assertTrue(any("docs/modules/<id>.md" in e for e in self.finish()["errors"]))

    def test_placeholder_words_allowed_in_non_engineering_markdown(self):
        self.write("README.md", "# README\n\nThe words TODO and TBD are legitimate here.\n")
        self.assertEqual(self.finish()["errors"], [])

    def test_placeholder_still_detected_in_engineering_reference(self):
        _, doc = self.add_module(complete=False)
        self.write(doc, "# New\n\nFILL_ME\n")
        self.assertIn("placeholder", self.finish()["quality"][doc])

    def test_new_module_needs_index_entry(self):
        self.add_module()
        self.write(INDEX, "# Index\n\n[Thing](../modules/thing.md)\n")
        with self.assertRaisesRegex(Invalid, "missing index entry"):
            self.finish()

    def test_new_module_needs_document(self):
        _, doc = self.add_module()
        (self.root / doc).unlink()
        with self.assertRaisesRegex(Invalid, "missing tracked file"):
            self.finish()

    def register_landed_billing(self):
        source = "backend/billing/service.py"
        doc = "docs/architecture/billing.md"
        # Billing source and canonical document landed before governance
        # activation. The follow-up only registers this existing capability.
        self.write(source, "def charge():\n    return 1\n")
        self.write(doc, "# Billing\n\nBilling uses the existing provider adapter.\n")
        self.base = self.commit()
        self.policy["modules"].append({"id":"billing", "globs":["backend/billing/**"], "doc":doc})
        self.write(REGISTRY, dump(self.policy))
        self.write(INDEX, "# Index\n\n[Thing](../modules/thing.md)\n[Old](old.md)\n[Billing](billing.md)\n")
        return source, doc

    def test_register_landed_billing_reference_without_rewriting_it(self):
        _, doc = self.register_landed_billing()
        result = self.finish()
        self.assertEqual(result["errors"], [])
        self.assertIn("billing", result["new_modules"])
        self.assertNotIn(doc, result["new_documents"])
        self.assertNotIn(doc, result["required_documents"])

    def test_register_landed_billing_with_source_change_still_requires_doc(self):
        source, doc = self.register_landed_billing()
        self.write(source, "def charge():\n    return 2\n")
        result = self.finish()
        self.assertIn(doc, result["missing_changes"])
        self.assertNotIn(source, result["unknown_paths"])
        self.assertNotIn(doc, result["new_documents"])
        self.write(doc, "# Billing\n\nBilling uses the revised charge contract.\n")
        self.assertEqual(self.finish()["errors"], [])

    def test_new_architecture_doc_cannot_replace_new_module_path(self):
        source = "backend/billing/service.py"
        doc = "docs/architecture/billing.md"
        self.write(source, "def charge():\n    return 1\n")
        self.write(doc, "# Billing\n\nNew billing reference.\n")
        self.policy["modules"].append({"id":"billing", "globs":["backend/billing/**"], "doc":doc})
        self.write(REGISTRY, dump(self.policy))
        self.write(INDEX, "# Index\n\n[Thing](../modules/thing.md)\n[Old](old.md)\n[Billing](billing.md)\n")
        self.assertTrue(any("docs/modules/<id>.md" in e for e in self.finish()["errors"]))

    def test_helper_mapping_needs_same_module_doc_only(self):
        self.write("backend/routes/helper.py", "x = 1\n")
        self.policy["modules"][0]["globs"].append("backend/routes/helper.py")
        self.write(REGISTRY, dump(self.policy))
        self.update_doc()
        self.assertEqual(self.finish()["errors"], [])

    def test_unknown_registry_key(self):
        self.policy["bypass"] = True
        self.write(REGISTRY, dump(self.policy))
        with self.assertRaises(Invalid):
            registry(self.git, self.commit())

    def test_duplicate_module_doc(self):
        self.policy["modules"].append({"id":"duplicate", "globs":[SOURCE], "doc":DOC})
        self.write(REGISTRY, dump(self.policy))
        with self.assertRaisesRegex(Invalid, "duplicate module reference"):
            self.finish()

    def test_rename_uses_both_paths(self):
        target = "backend/routes/renamed.py"
        self.run_git("mv", SOURCE, target)
        report = detect(self.git, self.base, self.commit())
        self.assertIn(SOURCE, report["paths"])
        self.assertIn(target, report["unknown_paths"])
        self.assertIn(DOC, report["required_documents"])

    def test_rename_passes_with_map_and_doc(self):
        target = "backend/routes/renamed.py"
        self.run_git("mv", SOURCE, target)
        self.policy["modules"][0]["globs"] = [target]
        self.write(REGISTRY, dump(self.policy))
        self.update_doc(target)
        self.assertEqual(self.finish()["errors"], [])

    def test_delete_fails_without_doc(self):
        (self.root / SOURCE).unlink()
        self.assertIn(DOC, self.finish()["missing_changes"])

    def test_delete_passes_with_historical_source_link_and_doc(self):
        (self.root / SOURCE).unlink()
        self.write(DOC, complete_doc().replace("../../" + SOURCE,
            "https://github.com/seantunley/tradeapp/blob/" + "a"*40 + "/" + SOURCE)
            .replace("before reading its scoped records", "before this endpoint was retired"))
        self.assertEqual(self.finish()["errors"], [])

    def test_missing_history(self):
        with self.assertRaises(Invalid):
            self.git.comparison("0"*40, self.base)

    def test_docs_only(self):
        self.update_doc()
        self.assertEqual(self.finish()["errors"], [])

    def test_governance_only_no_form(self):
        self.write("AGENTS.md", "# Agent instructions\n\nOwner review applies.\n")
        self.write("scripts/documentation/new_helper.py", "x = 1\n")
        self.assertEqual(self.finish()["errors"], [])

    def test_test_only_no_form(self):
        self.write("backend/tests_docstore/test_new.py", "def test_one():\n    assert True\n")
        self.assertEqual(self.finish()["errors"], [])

    def test_invalid_asset_exemption_fails(self):
        self.write(NON_SOURCE, dump({"globs": [], "paths": ["backend/routes/new.py"]}))
        with self.assertRaisesRegex(Invalid, "non-source path"):
            self.finish()

    def test_missing_heading_and_na(self):
        self.assertIn("section:Testing", check_document("# Test\n", ["Testing"]))
        self.assertIn("unsupported-section:Testing", check_document("# Test\n\n## Testing\n\nN/A", ["Testing"]))
        self.assertNotIn("unsupported-section:Testing", check_document("# Test\n\n## Testing\n\nNot applicable because this is a historical observation.", ["Testing"]))

    def test_links_and_case(self):
        errors = check_links(self.git, self.base, DOC, "[x](../../backend/routes/Thing.py) [y](#missing)")
        self.assertEqual(len(errors), 2)
        self.assertEqual(check_links(self.git, self.base, DOC, "[x](#architecture)"), [])

    def test_unsafe_mermaid(self):
        self.assertTrue(unsafe_diagram("flowchart TD\nclick A callback"))
        with self.assertRaises(Invalid):
            blocks("```mermaid\nflowchart TD\nA --> B")

    def test_optional_inventory_reproducibility(self):
        self.write(SOURCE, 'import os\nx = os.getenv("NEW_SETTING", "safe")\n')
        self.update_doc()
        report = self.finish()
        self.assertEqual(report["errors"], [])
        self.assertEqual(inventory(self.git, report["head"]), inventory(self.git, report["head"]))

    def test_remove_mapping_does_not_remove_impact(self):
        self.change()
        self.policy["modules"][0]["globs"] = ["backend/unrelated.py"]
        self.write(REGISTRY, dump(self.policy))
        report = self.finish()
        self.assertIn(DOC, report["missing_changes"])
        self.assertIn(SOURCE, report["unknown_paths"])

    def test_unchanged_unmapped_source_is_not_ignored(self):
        self.policy["modules"][0]["globs"] = ["backend/unrelated.py"]
        self.write(REGISTRY, dump(self.policy))
        self.update_doc()
        self.assertIn(SOURCE, self.finish()["unknown_paths"])

    def test_docs_only_broken_links(self):
        self.write(DOC, complete_doc() + "\n[Broken](missing.md)\n")
        self.assertTrue(any("link-missing" in e for e in self.finish()["errors"]))

    def test_no_overwrite(self):
        scaffold(self.root, "new", [SOURCE])
        with self.assertRaises(FileExistsError):
            scaffold(self.root, "new", [SOURCE])

    def test_unusual_filename_and_traversal(self):
        name = "backend/routes/space name;$literal.py"
        self.write(name, "x = 1\n")
        self.assertIn(name, detect(self.git, self.base, self.commit())["paths"])
        with self.assertRaises(Invalid):
            self.git.read(self.base, "../outside")
        (self.root / "docs/link.md").symlink_to("/etc/passwd")
        with self.assertRaises(Invalid):
            self.git.read(self.commit(), "docs/link.md")

    def test_baseline_is_advisory_not_a_pr_gate(self):
        self.write(BASELINE, dump({OLD_DOC:["section:Testing"]}))
        self.assertEqual(self.finish()["errors"], [])

    def test_baseline_cannot_waive_actual_broken_links(self):
        self.write(BASELINE, dump({OLD_DOC:["link-missing:missing.md"]}))
        self.write(OLD_DOC, "# Historical reference\n\n[Broken](missing.md)\n")
        self.assertIn("link-missing:missing.md", self.finish()["quality"][OLD_DOC])

    def test_thin_existing_doc_is_a_review_finding_not_a_template_failure(self):
        self.write(DOC, "# Thing\n\nA short replacement for independent review.\n")
        result = self.finish()
        self.assertEqual(result["errors"], [])
        self.assertIn("section:Testing", result["baseline_debt"][DOC])

    def test_merge_base_advancement_no_form(self):
        self.write("docs/independent.md", "# Independent\n\nUnrelated documentation.\n")
        self.base = self.commit()
        self.change()
        self.update_doc()
        self.assertEqual(self.finish()["errors"], [])

    def test_no_diagram_render_for_unchanged_document(self):
        self.write("docs/independent.md", "# Independent\n\nUnrelated documentation.\n")
        self.assertEqual(self.finish()["diagrams"], [])

    def test_remediation_queue_groups_legacy_reference(self):
        from remediation import plan, issue_body
        self.write(DOC, complete_doc() + "\nHistorical baseline: source review required.\n")
        head = self.commit()
        queue = plan(self.git, head)
        self.assertEqual(len(queue), 1)
        self.assertEqual(queue[0]["source_paths"], [SOURCE])
        self.assertEqual(queue, plan(self.git, head))
        self.assertIn(queue[0]["id"], issue_body(queue[0]))
        self.assertIn("independent", issue_body(queue[0]))

    def test_config_fallback_change_is_detected_by_optional_inventory(self):
        self.write(SOURCE, 'import os\nLIMIT = int(os.environ.get("LIMIT") or 10)\n')
        first = self.commit()
        self.write(SOURCE, 'import os\nLIMIT = int(os.environ.get("LIMIT") or 20)\n')
        second = self.commit()
        self.assertNotEqual(inventory(self.git, first), inventory(self.git, second))

    def test_bracket_route_filename_is_literal(self):
        path = "mobile/app/[id].tsx"
        self.write(path, "export default function Page() {}\n")
        head = self.commit()
        self.assertTrue(self.git.read(head, path))
        self.assertTrue(matches(path, path))
        self.assertFalse(matches("mobile/app/i.tsx", path))

    def test_parenthesized_and_encoded_markdown_paths(self):
        self.write("mobile/app/(app)/[id].tsx", "export default function Page() {}\n")
        head = self.commit()
        for target in ["../../mobile/app/(app)/[id].tsx", "../../mobile/app/%28app%29/%5Bid%5D.tsx"]:
            self.assertEqual(check_links(self.git, head, DOC, "[Route]("+target+")"), [])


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
        # On a draft it runs and fails, so a draft's commit never carries a passing check of this name (#1310).
        self.assertIn('if [ "$DRAFT" = true ]; then echo "::error::Draft pull request', text)
        self.assertIn('converted_to_draft', text)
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

    def test_DG25_only_a_finished_audit_exits_3(self):
        # The weekly workflow turns 3 alone into a warning (#1598): an audit that couldn't run must still fail it.
        script = Path(__file__).resolve().parents[1] / 'check_drift.py'
        with tempfile.TemporaryDirectory() as tmp:
            good, bad, out = Path(tmp) / 'good.json', Path(tmp) / 'bad.json', Path(tmp) / 'out.json'
            good.write_text('{}')
            bad.write_text('not json')
            code = lambda path, *args: subprocess.run([sys.executable, str(path), *args], capture_output=True).returncode
            self.assertEqual(code(script, '--previous', str(bad), '--output', str(out)), 1)
            self.assertEqual(code(script, '--unknown'), 2)
            self.assertEqual(code(script.with_name('missing.py')), 2)
            self.assertFalse(out.exists())
            self.assertEqual(code(script, '--previous', str(good), '--output', str(out)), 3)
            self.assertTrue(out.exists())


if __name__ == '__main__':
    unittest.main()
