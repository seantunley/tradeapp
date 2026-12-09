"""New-module candidates are indicators, not a claim to infer arbitrary code semantics."""
from common import Invalid, SECTIONS, matches


def validate_candidates(report, policy, declaration):
    errors = []
    classifications = declaration["candidates"]
    if set(classifications) != set(report["module_candidates"]):
        errors.append("classify every added/renamed discovery-root path, and no unrelated paths")
    modules = {m["id"]: m for m in policy["modules"]}
    for path, decision in classifications.items():
        if not isinstance(decision, dict) or set(decision) != {"module", "rationale"}:
            raise Invalid("invalid candidate classification")
        module = modules.get(decision["module"])
        if not module or not any(matches(path, g) for g in module["source_globs"]):
            errors.append("candidate must be owned by its declared module: " + path)
        if len(decision["rationale"].split()) < 8:
            errors.append("candidate needs a specific capability/helper rationale: " + path)
    for mid in report["new_modules"]:
        module = modules[mid]
        if module["status"] != "accepted" or set(module["required_sections"]) != set(SECTIONS):
            errors.append("new module cannot inherit baseline exemptions: " + mid)
        if not {"component", "sequence"} <= set(module["required_diagrams"]):
            errors.append("new module needs component and sequence diagrams: " + mid)
        if not module["canonical_doc"].startswith("docs/modules/"):
            errors.append("new capability requires dedicated docs/modules reference: " + mid)
    return errors
