"""Bounded dealer application data; incomplete drafts never imply acceptance."""
from typing import Literal, Optional

from pydantic import BaseModel, ConfigDict, EmailStr, Field, field_validator

from models.registration import PROVINCES


class OnboardingDetails(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)
    registered_name: str = Field(default="", max_length=120)
    entity_type: Literal["", "company", "sole_proprietor", "other"] = ""
    company_reg_no: str = Field(default="", max_length=40)
    vat_registered: Literal["", "yes", "no", "unsure"] = ""
    vat_no: str = Field(default="", max_length=20)
    tax_no: str = Field(default="", max_length=30)
    address: str = Field(default="", max_length=400)
    same_registered_address: bool = True
    registered_address: str = Field(default="", max_length=400)
    regions: list[str] = Field(default_factory=list, max_length=9)
    additional_sites: list[str] = Field(default_factory=list, max_length=20)
    website: str = Field(default="", max_length=200)
    accounts_contact_name: str = Field(default="", max_length=120)
    accounts_contact_phone: str = Field(default="", max_length=30)
    accounts_contact_email: str = Field(default="", max_length=254)
    notifications: Literal["", "email", "phone", "both"] = ""
    privacy_acknowledged: bool = False
    application_declaration: bool = False
    marketing_opt_in: bool = False

    @field_validator("*")
    @classmethod
    def plain_text(cls, value):
        values = value if isinstance(value, list) else [value]
        for item in values:
            if isinstance(item, str) and any(c in item for c in "\r\n\x00<>"):
                raise ValueError("Use plain text on one line.")
        return value

    @field_validator("regions")
    @classmethod
    def valid_regions(cls, value):
        if any(region not in PROVINCES for region in value) or len(set(value)) != len(value):
            raise ValueError("Select valid, distinct provinces.")
        return value

    @field_validator("additional_sites")
    @classmethod
    def valid_sites(cls, value):
        if any(len(site) > 400 for site in value):
            raise ValueError("Branch addresses must be at most 400 characters.")
        return value

    def submission_problem(self) -> Optional[str]:
        import re
        from pydantic import TypeAdapter, EmailStr, ValidationError
        if len(self.registered_name) < 2 or not self.entity_type:
            return "Enter the registered business name and business type."
        if self.entity_type == "company" and not re.fullmatch(r"[0-9]{4}/[0-9]{6}/[0-9]{2}", self.company_reg_no):
            return "Enter the CIPC number in YYYY/NNNNNN/NN format."
        if not self.vat_registered:
            return "Select your VAT registration status."
        if self.vat_registered == "yes" and not re.fullmatch(r"4[0-9]{9}", self.vat_no):
            return "Enter a valid 10-digit VAT number."
        if self.tax_no and not re.fullmatch(r"[0-9]{10}", self.tax_no):
            return "Enter a 10-digit income tax number, or leave it blank."
        if not self.address or (not self.same_registered_address and not self.registered_address):
            return "Enter the trading and registered addresses."
        if not self.regions or any(not site.strip() for site in self.additional_sites):
            return "Select regions and complete each additional branch address."
        if self.accounts_contact_email:
            try:
                TypeAdapter(EmailStr).validate_python(self.accounts_contact_email)
            except ValidationError:
                return "Enter a valid accounts email."
        if not self.notifications or not self.privacy_acknowledged or not self.application_declaration:
            return "Choose a contact preference and accept the application declarations."
        return None

    def normalized(self) -> dict:
        data = self.model_dump()
        if self.entity_type == "sole_proprietor":
            data["company_reg_no"] = ""
        if self.vat_registered != "yes":
            data["vat_no"] = ""
        if self.same_registered_address:
            data["registered_address"] = self.address
        return data


class DraftFields(OnboardingDetails):
    first_name: str = Field(default="", max_length=60)
    surname: str = Field(default="", max_length=60)
    dealership: str = Field(default="", max_length=120)
    email: str = Field(default="", max_length=254)
    mobile: str = Field(default="", max_length=20)
    province: str = Field(default="", max_length=30)
    role: str = Field(default="", max_length=40)
    referral_code: str = Field(default="", max_length=20)


class DraftCommand(BaseModel):
    """`send_link` emails a one-time link to continue on another device and `resume` uses one (`grant`, with no
    token); `send_code` emails a code to the draft's address and `verify_email` checks it (`code`) (#727)."""
    model_config = ConfigDict(extra="forbid")
    action: Literal["start", "read", "save", "discard", "send_link", "resume", "send_code", "verify_email"]
    token: Optional[str] = Field(default=None, pattern=r"^[a-f0-9]{64}$")
    revision: int = Field(default=0, ge=0, le=10000)
    step: int = Field(default=0, ge=0, le=5)
    data: Optional[DraftFields] = None
    grant: Optional[str] = Field(default=None, pattern=r"^[a-f0-9]{64}$")
    code: Optional[str] = Field(default=None, pattern=r"^[0-9]{6}$")


def _plain(value: str, lines: bool) -> str:
    if any(c in value for c in "\x00<>") or (not lines and any(c in value for c in "\r\n")):
        raise ValueError("Use plain text." if lines else "Use plain text on one line.")
    return value


class InfoRequest(BaseModel):
    """An admin asks the applicant for more information (#724). The applicant reads it from the emailed link."""
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)
    message: str = Field(min_length=1, max_length=1000)

    @field_validator("message")
    @classmethod
    def plain(cls, value):
        return _plain(value, lines=True)


class InfoReply(BaseModel):
    """The applicant's answer, sent once with the reply link's secret; `document_ids` names the files they saw."""
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)
    action: Literal["read", "send"]
    token: str = Field(pattern=r"^[a-f0-9]{64}$")
    message: str = Field(default="", max_length=2000)
    document_ids: list[str] = Field(default_factory=list, max_length=8)

    @field_validator("message")
    @classmethod
    def plain(cls, value):
        return _plain(value, lines=True)

    @field_validator("document_ids")
    @classmethod
    def ids(cls, value):
        import re
        if any(not re.fullmatch(r"[a-f0-9]{32}", v) for v in value):
            raise ValueError("Unknown document.")
        return value


class DocumentRemoval(BaseModel):
    """The applicant removes one of their draft's supporting documents (#728)."""
    model_config = ConfigDict(extra="forbid")
    token: str = Field(pattern=r"^[a-f0-9]{64}$")
    id: str = Field(pattern=r"^[a-f0-9]{32}$")


class AcceptApplication(BaseModel):
    """An admin's acceptance: a new dealership from the application unless an existing one is named. `email` and
    `dealership` put right what the applicant typed (#1612), held to the application's own rules
    (routes/access_requests.AccessRequestIn); left out, the application's stand."""
    model_config = ConfigDict(extra="forbid", strict=True, str_strip_whitespace=True)
    email: Optional[EmailStr] = None
    dealership: Optional[str] = Field(default=None, min_length=2, max_length=120)
    dealership_id: Optional[str] = Field(default=None, min_length=1, max_length=100, pattern=r"^[^\x00]*$")
    manager: bool = False
    cover_agent: bool = False

    @field_validator("dealership")
    @classmethod
    def one_line(cls, value):
        if value and any(c in value for c in "\r\n\x00<>"):
            raise ValueError("Use plain text on one line.")
        return value


class DeclineApplication(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)
    reason: str = Field(min_length=1, max_length=300)

    @field_validator("reason")
    @classmethod
    def one_line(cls, value):
        if any(c in value for c in "\r\n\x00<>"):
            raise ValueError("Use plain text on one line.")
        return value
