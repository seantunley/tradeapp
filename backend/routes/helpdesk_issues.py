"""Manager-reviewed outbound issue requests. No automatic export of ticket content."""
from __future__ import annotations

import asyncio
import hashlib
import os
import re
import secrets

import httpx
import docstore
from fastapi import APIRouter, Depends, HTTPException
from pydantic import Field, model_validator

from core import helpdesk as desk
from core.auth import get_current_user
from routes.helpdesk import SupportRoute, Version, private

router = APIRouter(prefix="/helpdesk/tickets", dependencies=[Depends(private)], route_class=SupportRoute)
URL = "https://api.github.com/repos/seantunley/tradeapp/issues"
# A second line of defence after the blank review form. A manager must review names and context.
PRIVATE = re.compile(r"@|https?://|\b[A-HJ-NPR-Z0-9]{17}\b|\bTA\d{6,}\b|(?:\d[\s()-]*){9}|"
                     r"\b(?:password|secret|api[_ -]?key|token|authorization|otp)\s*[:=]|"
                     r"\b(?:github_pat_|gh[pors]_)[\w]+|\bbearer\s+\S+|[\x00-\x08\x0b-\x1f]", re.I)


class Draft(Version):
    title: str = Field(min_length=5, max_length=120, pattern=r"^[^\n\r]+$")
    description: str = Field(min_length=10, max_length=3000)

    @model_validator(mode="after")
    def reviewed(self):
        if PRIVATE.search(self.title + "\n" + self.description):
            raise ValueError("Remove identifiers, links and sensitive values before submitting.")
        return self


class Link(Version):
    number: int = Field(ge=1, le=9999999999)


def configured():
    token = os.getenv("HELPDESK_GITHUB_TOKEN", "").strip()
    if not token:
        raise HTTPException(503, "Issue integration has not been configured.")
    return token


async def remote(number=None, payload=None, *, preview=False):
    headers = {"Authorization": "Bearer " + configured(), "Accept": "application/vnd.github+json"}
    try:
        async with asyncio.timeout(12), httpx.AsyncClient(trust_env=False, follow_redirects=False, timeout=8) as client:
            response = (await client.get(f"{URL}/{number}", headers=headers) if number
                        else await client.post(URL, headers=headers, json=payload))
            if not number and response.status_code in (400, 401, 403, 404, 410, 422, 429):
                raise Refused()
            response.raise_for_status()
            result = response.json()
            if (type(result["number"]) is not int or result["number"] < 1 or "pull_request" in result
                    or (number and result["number"] != number) or result["state"] not in ("open", "closed")
                    or result["url"] != f"{URL}/{result['number']}"):
                raise ValueError()
            if preview:
                if not isinstance(result.get("title"), str) or not result["title"].strip():
                    raise ValueError()
                return {"number": number, "title": result["title"][:256], "state": result["state"]}
            return result["number"], result["state"]
    except (TimeoutError, httpx.HTTPError, KeyError, ValueError, TypeError):
        raise HTTPException(502, "Check GitHub and link an existing issue if it was created.") from None


class Refused(Exception):
    """A definitive refusal from the issue service, safe to correct and retry."""


async def checked(user, tid, version):
    if user["role"] != desk.MANAGER:
        raise HTTPException(403, "Only a helpdesk manager can manage issues.")
    if version is None:
        await docstore.lock("helpdesk:" + tid)
    t = await desk.ticket(user, tid, version)
    if t["category"] not in ("bug", "feature") or t["public"]:
        raise HTTPException(409, "Only bug reports and feature requests can be linked.")
    return t


async def save(t, user, number, state):
    previous = t.get("issue_number")
    t.update(issue_number=number, issue_state=state, issue_claim=None)
    action = f"Engineering issue #{number} · {state}"
    if previous and previous != number:
        action = f"Replaced engineering issue #{previous} with #{number} · {state}"
    await desk.event(t, user, action, internal=True)
    return await desk.detail(t, user)


@router.post("/{tid}/issue")
async def create_issue(tid: str, body: Draft, user: dict = Depends(get_current_user)):
    # Commit a durable claim before POST. An uncertain result, including a lost process,
    # blocks a second POST. A manager can reconcile by linking the number instead.
    claim = secrets.token_hex(16)
    async with desk.writing(user):
        t = await checked(user, tid, body.version)
        if t.get("issue_number") or t.get("issue_claim"):
            raise HTTPException(409, "Check the existing request in GitHub and link it by number.")
        configured()
        payload = {"title": body.title, "body": body.description, "labels": [t["category"]]}
        t.update(issue_claim=claim, issue_state="pending",
                 review_digest=hashlib.sha256((body.title + "\n" + body.description).encode()).hexdigest())
        await desk.event(t, user, "Issue submission requested", internal=True)
    try:
        result = await remote(payload=payload)
    except Refused:
        result = None
    async with desk.writing(user):
        t = await checked(user, tid, None)
        if t.get("issue_claim") != claim or t.get("issue_number"):
            raise HTTPException(409, "Issue link changed. Check GitHub and refresh.")
        if result:
            return await save(t, user, *result)
        t.update(issue_claim=None, issue_state=None)
        await desk.event(t, user, "Issue submission refused", internal=True)
    raise HTTPException(502, "GitHub declined the request. Check the configuration and refresh.")


@router.post("/{tid}/preview")
async def preview_issue(tid: str, body: Link, user: dict = Depends(get_current_user)):
    async with desk.writing(user):
        await checked(user, tid, body.version)
    return await remote(number=body.number, preview=True)


@router.post("/{tid}/unlink")
async def unlink(tid: str, body: Version, user: dict = Depends(get_current_user)):
    async with desk.writing(user):
        t = await checked(user, tid, body.version)
        number = t.get("issue_number")
        if not number or t.get("issue_claim"):
            raise HTTPException(409, "Only a confirmed issue link can be removed.")
        t.update(issue_number=None, issue_state=None)
        await desk.event(t, user, f"Removed engineering issue #{number}", internal=True)
        return await desk.detail(t, user)


@router.post("/{tid}/link")
async def link(tid: str, body: Link, user: dict = Depends(get_current_user)):
    async with desk.writing(user):
        t = await checked(user, tid, body.version)
        if t.get("issue_number") == body.number:
            raise HTTPException(409, "This issue is already linked.")
    result = await remote(number=body.number)
    async with desk.writing(user):
        return await save(await checked(user, tid, body.version), user, *result)


@router.post("/{tid}/sync")
async def sync(tid: str, body: Version, user: dict = Depends(get_current_user)):
    async with desk.writing(user):
        t = await checked(user, tid, body.version)
        number = t.get("issue_number")
        if not number:
            raise HTTPException(409, "Link an issue first.")
    result = await remote(number=number)
    async with desk.writing(user):
        t = await checked(user, tid, body.version)
        if result[1] == t["issue_state"]:
            return await desk.detail(t, user)
        return await save(t, user, *result)
