import pytest
from pydantic import ValidationError

from models.onboarding import DraftCommand, DraftFields, OnboardingDetails


def complete(**overrides):
    values = dict(registered_name="Example Motors", entity_type="company", company_reg_no="2020/123456/07",
                  vat_registered="no", address="1 Road", regions=["Western Cape"], notifications="email",
                  privacy_acknowledged=True, application_declaration=True)
    values.update(overrides)
    return OnboardingDetails(**values)


def test_draft_accepts_incomplete_but_submission_does_not():
    assert DraftFields().submission_problem()
    assert DraftCommand(action="start").data is None
    assert complete().submission_problem() is None


def test_conditional_fields():
    assert complete(vat_registered="yes").submission_problem()
    assert complete(same_registered_address=False).submission_problem()
    assert complete(application_declaration=False).submission_problem()
    assert complete(additional_sites=[""]).submission_problem()
    assert complete(vat_no="4999999999").normalized()["vat_no"] == ""
    assert complete().normalized()["registered_address"] == "1 Road"


def test_unbounded_or_invalid_payloads_rejected():
    with pytest.raises(ValidationError):
        DraftFields(regions=["Invalid"])
    with pytest.raises(ValidationError):
        DraftFields(additional_sites=["x" * 401])
    with pytest.raises(ValidationError):
        DraftFields(extra_field="unexpected")
    with pytest.raises(ValidationError):
        DraftCommand(action="read", token="not-a-token")
