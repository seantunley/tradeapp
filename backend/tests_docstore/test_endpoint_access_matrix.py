"""Who may call each API endpoint (#1502). ACCESS below lists every route of the real app under the people who may call
it. A new endpoint fails test_every_endpoint_is_listed until it is listed too, so none ships without that decision.
test_only_those_listed_get_in then calls every route as each kind of person, on dealership B's records.
"""
import contextvars
import copy
import os
import re
import socket
import sys
import uuid
from collections import OrderedDict, deque
from datetime import datetime, timedelta, timezone
from types import SimpleNamespace

import httpx

from test_api_core import auth, pytestmark, run  # noqa: F401  (pytestmark: skip without a database)
from test_tenancy import MARK, SUB_B, _config_env, bodies, seed_b

# Dealership B owns every record that is asked for; dealership A is the outsider. B and C are one dealer group.
NOW = datetime.now(timezone.utc)
SOON, AGO = (NOW + timedelta(hours=1)).isoformat(), (NOW - timedelta(hours=2)).isoformat()
MANAGER = {"role": "dealer", "is_manager": True}
OPERATOR = {"role": "admin", "security_operator": True}
PEOPLE = {
    "dealer": {"id": "ub", "role": "dealer", "dealership_id": "DB"},  # loaded the car
    "manager": {**MANAGER, "id": "mb", "dealership_id": "DB", "is_cover_agent": True},
    "group manager": {**MANAGER, "id": "gm", "dealership_id": "DC", "dealer_group_id": "G"},
    "other dealer": {"id": "ua", "role": "dealer", "dealership_id": "DA"},
    "other manager": {**MANAGER, "id": "ma", "dealership_id": "DA"},
    "cover agent": {"id": "agent", "role": "dealer", "dealership_id": "DA", "is_cover_agent": True},
    "regional manager": {"id": "reg", "role": "regional_manager", "reporting_group_id": "G", "reporting_mode": "group"},
    "helpdesk agent": {"id": "hd1", "role": "helpdesk_agent"},
    "helpdesk manager": {"id": "hd2", "role": "helpdesk_manager"},
    "admin": {"id": "adm", "role": "admin"},
    "security operator": {**OPERATOR, "id": "op"},
    "stale operator": {**OPERATOR, "id": "op"},  # signed in, but the second factor was given 2 hours ago
    # Sign-ins that no longer count, each of someone who could otherwise do the most.
    "expired": {**OPERATOR, "id": "op"},
    "signed out": {**OPERATOR, "id": "gone", "session_gen": 1},
    "archived admin": {**OPERATOR, "id": "arch", "archived_at": AGO, "active": False},
    "switched-off manager": {**MANAGER, "id": "off", "dealership_id": "DB", "is_cover_agent": True, "active": False},
}
CALLERS = ("nobody", "garbage", *PEOPLE)
NOT_SIGNED_IN = ("nobody", "garbage", "expired", "signed out", "archived admin", "switched-off manager")
TEAM = ("dealer", "manager", "group manager")  # those who act for dealership B
OUTSIDERS = ("other dealer", "other manager", "cover agent")
DEALERS = (*TEAM, *OUTSIDERS)
MANAGERS = ("manager", "group manager", "other manager")
STALE = "stale operator"
ADMINS = ("admin", "security operator", STALE)
LIVE = (*DEALERS, "regional manager", "helpdesk agent", "helpdesk manager", "admin", "security operator")

# who: (the callers let in, the one most plainly entitled first; the routes)
ACCESS = {
    # No sign-in is needed: the page before one, the health checks and the public assets.
    "anyone": (CALLERS, """
        GET /api/
        POST /api/access-requests
        POST /api/access-requests/draft
        GET /api/app-config
        POST /api/auth/forgot-password
        POST /api/auth/login
        POST /api/auth/logout
        POST /api/auth/passkey/options
        POST /api/auth/passkey/verify
        POST /api/auth/register
        POST /api/auth/reset-password
        POST /api/client-errors
        GET /api/docs
        POST /api/helpdesk/public
        GET /api/openapi.json
        GET /api/operations/live
        GET /api/operations/ready
        GET /api/outside-guest/
        GET /api/outside-guest/fonts/antonio-latin.woff2
        GET /api/outside-guest/fonts/schibsted-grotesk-latin.woff2
        GET /api/partner-api/docs.pdf
        GET /api/partner/v1/health
        POST /api/public/license-disk/decode
        POST /api/public/valuation
        POST /api/push/release
        GET /api/push/web-key
        GET /api/redoc
        GET /docs/oauth2-redirect
        GET /robots.txt
        """),
    # The secret in the request counts, never a session: a partner key, a signature, a refresh token, an emailed link.
    "holder of a secret": ((), """
        POST /api/access-requests/draft/documents
        POST /api/access-requests/draft/documents/delete
        POST /api/access-requests/reply
        POST /api/access-requests/reply/documents
        POST /api/access-requests/reply/documents/delete
        POST /api/auth/access
        POST /api/auth/mfa/enrol/confirm
        POST /api/auth/mfa/enrol/start
        POST /api/auth/mfa/verify
        POST /api/auth/renew
        POST /api/billing/lago/webhook
        POST /api/kredo/cartrust/callback
        GET /api/operations/status
        POST /api/outside-guest/{step}
        GET /api/partner/v1/usage/current-month
        GET /api/partner/v1/vin-lookup/{vin}
        GET /api/public/valuation/{reference}/pdf
        GET /api/share
        GET /api/share/photos/{digest}
        GET /api/share/status
        """),
    "signed in": ((*LIVE, STALE), """
        POST /api/auth/change-password
        GET /api/auth/devices
        GET /api/auth/me
        PATCH /api/auth/me
        GET /api/auth/mfa
        GET /api/auth/passkeys
        POST /api/auth/passkeys/register/verify
        GET /api/auth/session
        POST /api/auth/step-up
        GET /api/changes
        """),
    # Their own factors and devices: the second factor again when it is more than 10 minutes old.
    "just signed in": (LIVE, """
        DELETE /api/auth/devices/{device_id}
        DELETE /api/auth/mfa/totp
        POST /api/auth/mfa/totp/confirm
        POST /api/auth/mfa/totp/setup
        POST /api/auth/passkeys/register/options
        DELETE /api/auth/passkeys/{passkey_id}
        """),
    # A list holds only the caller's own: no record of dealership B may show in an outsider's answer.
    "dealers": (DEALERS, """
        GET /api/dealer/home-analytics
        POST /api/drafts
        POST /api/drafts/checkpoint
        POST /api/helpdesk/tickets
        GET /api/inspection/features
        PUT /api/inspection/learning
        POST /api/inspection/learning/suggestions
        GET /api/inspection/preferences
        PATCH /api/inspection/preferences
        POST /api/inspection/conditions
        POST /api/inspection/photo/{slot}
        POST /api/inspection/recordings
        POST /api/inspection/voice
        POST /api/inspection/voice/ready
        POST /api/inspection/voice/video
        GET /api/my-dealership
        PATCH /api/my-dealership
        GET /api/my-dealership/invoice-details.pdf
        POST /api/photo-uploads
        POST /api/recon/estimate
        POST /api/recon/photo
        POST /api/recon/research
        POST /api/recon/status
        POST /api/scan-links
        POST /api/submissions
        POST /api/stats/deal-outcomes/page
        GET /api/submissions/photos
        POST /api/support/feedback
        GET /api/trading-desk/receiving
        POST /api/vehicle-page
        """),
    "dealers and admins": ((*DEALERS, *ADMINS), """
        GET /api/ads/active
        GET /api/alerts
        POST /api/alerts/read
        GET /api/alerts/unread
        POST /api/auth/download-grant
        DELETE /api/auth/me
        GET /api/cover/received-batch
        GET /api/dealer/recent-submissions-ticker
        GET /api/drafts
        GET /api/history
        GET /api/live-listings
        GET /api/live-listings/details
        GET /api/live-listings/preferences
        PUT /api/live-listings/preferences
        POST /api/operations/client-performance
        GET /api/rewards/me
        POST /api/rewards/redeem
        POST /api/scan-events
        GET /api/stats/covers-30d
        GET /api/stats/deal-outcomes
        GET /api/stats/deal-outcomes/list
        GET /api/stock
        GET /api/stock/export.csv
        GET /api/submissions/my
        GET /api/suppliers
        GET /api/trading-desk/access
        POST /api/vehicles/license-disk/decode
        GET /api/vehicles/options
        POST /api/vehicles/vin-check
        GET /api/vin-reports/available
        GET /api/vin-reports/makes
        GET /api/vin-reports/mine
        POST /api/vin-reports/order
        """),
    "managers": (MANAGERS, """
        GET /api/billing/account
        GET /api/billing/credits
        POST /api/billing/credits/requests
        GET /api/billing/invoices
        GET /api/external-dealers
        POST /api/external-dealers
        GET /api/outside-sales
        PUT /api/recon/network
        GET /api/recon/rates
        POST /api/recon/rates
        GET /api/recon/summary
        """),
    "managers and admins": ((*MANAGERS, *ADMINS), """
        POST /api/suppliers
        """),
    "cover agents": (("cover agent", "manager"), """
        POST /api/cover/deadlines
        GET /api/cover/declined-submissions
        GET /api/cover/given/photos
        GET /api/cover/mine
        PUT /api/cover/preferences
        PATCH /api/cover/preferences/make
        GET /api/cover/preferences/makes
        DELETE /api/cover/saved-cars/{sub_id}
        GET /api/cover/saved-searches
        POST /api/cover/saved-searches
        GET /api/cover/submissions
        DELETE /api/cover/submissions/{sub_id}/decline
        GET /api/cover/thumbnails
        GET /api/trading-desk/deadlines
        POST /api/trading-desk/deadlines
        GET /api/trading-desk/giving
        """),
    "the car's dealership": (TEAM, """
        POST /api/kredo/cartrust/order
        GET /api/submissions/{sub_id}/recordings/{recording_id}
        POST /api/submissions/{sub_id}/reports
        POST /api/submissions/{sub_id}/resubmit
        POST /api/submissions/{sub_id}/share
        POST /api/submissions/{sub_id}/trust-report/sections
        """),
    "the car's dealership and admins": ((*TEAM, *ADMINS), """
        GET /api/kredo/cartrust/pdf/{submission_id}
        GET /api/kredo/cartrust/status/{submission_id}
        POST /api/kredo/tu-values
        POST /api/kredo/vin-history
        POST /api/submissions/{sub_id}/ad-blurb
        GET /api/submissions/{sub_id}/condition
        PATCH /api/submissions/{sub_id}/condition
        POST /api/submissions/{sub_id}/condition
        PATCH /api/submissions/{sub_id}/identity
        PATCH /api/submissions/{sub_id}/license-disk
        POST /api/submissions/{sub_id}/market-analysis
        POST /api/submissions/{sub_id}/market-values/refresh
        GET /api/submissions/{sub_id}/panel-photos
        GET /api/submissions/{sub_id}/reconditioning.pdf
        GET /api/submissions/{sub_id}/trust-report/sections
        GET /api/submissions/{sub_id}/valuation-dealer-file.pdf
        GET /api/submissions/{sub_id}/valuation-with-offer.pdf
        GET /api/submissions/{sub_id}/valuation.pdf
        """),
    "the car's dealership, cover agents and admins": ((*TEAM, "cover agent", *ADMINS), """
        GET /api/submissions/{sub_id}
        GET /api/submissions/{sub_id}/covers
        GET /api/submissions/{sub_id}/market-values
        GET /api/submissions/{sub_id}/media
        GET /api/submissions/{sub_id}/people/{user_id}/photos/{digest}
        GET /api/submissions/{sub_id}/photos/{digest}
        GET /api/submissions/{sub_id}/reports
        GET /api/submissions/{sub_id}/reports/{report_type}.pdf
        """),
    "cover agents of another dealership": (("cover agent",), """
        PUT /api/cover/saved-cars/{sub_id}
        GET /api/cover/submissions/{sub_id}
        GET /api/cover/submissions/{sub_id}/cover-certificate.pdf
        POST /api/cover/submissions/{sub_id}/decline
        GET /api/cover/submissions/{sub_id}/history-arriving
        GET /api/cover/submissions/{sub_id}/trust-report.pdf
        PUT /api/cover/views/{sub_id}
        POST /api/submissions/{sub_id}/covers
        """),
    "managers of the dealership whose it is": (("manager", "group manager"), """
        GET /api/billing/invoices/{invoice_id}
        GET /api/billing/invoices/{invoice_id}/pdf
        PUT /api/external-dealers/{contact_id}
        GET /api/recon/actuals/{submission_id}
        DELETE /api/recon/actuals/{submission_id}/{index}
        PUT /api/recon/actuals/{submission_id}/{index}
        DELETE /api/recon/rates/{rate_id}
        PUT /api/recon/rates/{rate_id}
        POST /api/submissions/{sub_id}/covers/{cover_id}/decline
        PATCH /api/submissions/{sub_id}/deal
        GET /api/submissions/{sub_id}/deal-log
        GET /api/submissions/{sub_id}/external-covers
        POST /api/submissions/{sub_id}/external-covers
        POST /api/submissions/{sub_id}/external-covers/{cover_id}
        GET /api/submissions/{sub_id}/outside-confirmation
        POST /api/submissions/{sub_id}/outside-confirmation
        """),
    "managers of the dealership whose it is, and admins": (("manager", "group manager", *ADMINS), """
        PATCH /api/stock/{sid}
        POST /api/stock/{sid}/mark-sold
        POST /api/submissions/{sid}/transfer-to-stock
        POST /api/submissions/{sid}/untransfer-from-stock
        POST /api/submissions/{sub_id}/reconditioning/{index}/supplier
        DELETE /api/suppliers/{sid}
        PUT /api/suppliers/{sid}
        POST /api/suppliers/{sid}/restore
        """),
    "the person whose it is": (("dealer",), """
        DELETE /api/drafts/{draft_id}
        GET /api/drafts/{draft_id}
        GET /api/inspection/recordings/{recording_id}
        GET /api/push/events/{event_id}
        GET /api/scan-links/{link_id}
        POST /api/scan-links/{link_id}/disc
        POST /api/scan-links/{link_id}/take
        GET /api/vin-reports/request/{request_id}
        """),
    "the person whose it is and admins": (("dealer", *ADMINS), """
        GET /api/vin-reports/{order_id}
        GET /api/vin-reports/{order_id}/pdf
        """),
    "the cover agent whose it is": (("manager",), """
        DELETE /api/cover/saved-searches/{sid}
        PATCH /api/cover/saved-searches/{sid}
        """),
    "dealers, admins and support, for their own devices": ((*DEALERS, *ADMINS, "helpdesk agent", "helpdesk manager"), """
        GET /api/notifications/preferences
        PUT /api/notifications/preferences
        POST /api/register-push
        POST /api/unregister-push
        """),
    "dealers and support": ((*DEALERS, "helpdesk agent", "helpdesk manager"), """
        GET /api/helpdesk/tickets
        """),
    "the ticket's dealer and support": (("dealer", "helpdesk agent", "helpdesk manager"), """
        GET /api/helpdesk/tickets/{tid}
        POST /api/helpdesk/tickets/{tid}
        GET /api/helpdesk/tickets/{tid}/attachments/{eid}
        """),
    "support": (("helpdesk agent", "helpdesk manager"), """
        GET /api/helpdesk/agents
        GET /api/helpdesk/updates
        """),
    "support managers": (("helpdesk manager",), """
        POST /api/helpdesk/tickets/{tid}/issue
        POST /api/helpdesk/tickets/{tid}/link
        POST /api/helpdesk/tickets/{tid}/preview
        POST /api/helpdesk/tickets/{tid}/sync
        POST /api/helpdesk/tickets/{tid}/unlink
        """),
    "regional managers": (("regional manager",), """
        GET /api/admin/dealer-directory/car
        GET /api/admin/dealer-directory/car-photos
        GET /api/admin/dealer-directory/cars
        POST /api/auth/regional-sign-out
        """),
    "regional managers and admins": (("regional manager", *ADMINS), """
        GET /api/admin/dealer-directory
        GET /api/admin/dealer-directory/analytics
        GET /api/admin/dealer-directory/hierarchy
        GET /api/admin/dealer-directory/team
        """),
    "admins": (ADMINS, """
        GET /api/ads/images/{image_hash}
        GET /api/admin/access-network
        GET /api/admin/ads
        DELETE /api/admin/ads/{slot_number}
        GET /api/admin/ads/{slot_number}
        PUT /api/admin/ads/{slot_number}
        POST /api/admin/ads/{slot_number}/review
        POST /api/admin/ads/tools/preview
        GET /api/admin/ads/tools/reports
        GET /api/admin/ai
        GET /api/admin/ai/models
        GET /api/admin/audit
        GET /api/admin/audit/events
        GET /api/admin/audit/export.csv
        GET /api/admin/audit/integrity
        POST /api/admin/audit/verify
        GET /api/admin/audit/{collection}/{entity_id}
        GET /api/admin/ava
        GET /api/admin/billing/balances
        GET /api/admin/billing/clients
        PATCH /api/admin/billing/clients/{client_id}
        POST /api/admin/billing/clients/{client_id}/start
        POST /api/admin/billing/clients/{client_id}/stop
        GET /api/admin/billing/credits
        PUT /api/admin/billing/credits/bundles
        POST /api/admin/billing/credits/{payer}/adjust
        POST /api/admin/billing/credits/{payer}/move
        POST /api/admin/billing/credits/requests/{request_id}/cancel
        GET /api/admin/billing/invoices
        GET /api/admin/billing/invoices/{invoice_id}
        POST /api/admin/billing/invoices/{invoice_id}/payments
        POST /api/admin/billing/invoices/{invoice_id}/payments/{payment_id}/reverse
        GET /api/admin/billing/invoices/{invoice_id}/pdf
        GET /api/admin/billing/items
        PUT /api/admin/billing/items
        POST /api/admin/billing/payers/{payer}/charges/by-hand
        GET /api/admin/billing/overdue
        POST /api/admin/billing/payers/{payer}/reinstate
        POST /api/admin/billing/payers/{payer}/suspend
        GET /api/admin/billing/status
        POST /api/admin/billing/sync
        GET /api/admin/covers
        GET /api/admin/dealer-directory/applications
        GET /api/admin/dealer-groups
        POST /api/admin/dealer-groups
        DELETE /api/admin/dealer-groups/{group_id}
        PATCH /api/admin/dealer-groups/{group_id}
        GET /api/admin/dealer-groups/{group_id}/reporting-impact
        GET /api/admin/dealer-rating
        GET /api/admin/dealers
        DELETE /api/admin/dealers/{dealer_id}
        GET /api/admin/dealers/{dealer_id}
        PATCH /api/admin/dealers/{dealer_id}
        POST /api/admin/dealers/{dealer_id}/active
        POST /api/admin/dealers/{dealer_id}/archive
        POST /api/admin/dealers/{dealer_id}/photos
        POST /api/admin/dealers/{dealer_id}/restore
        GET /api/admin/dealers/{dealer_id}/summary
        GET /api/admin/dealerships
        POST /api/admin/dealerships
        GET /api/admin/dealerships/{dealership_id}
        PATCH /api/admin/dealerships/{dealership_id}
        GET /api/admin/dealerships/{dealership_id}/verification-documents
        GET /api/admin/dealerships/{dealership_id}/verification-documents/{document_id}
        POST /api/admin/dealerships/{dealership_id}/verification-documents/{document_id}/delete
        GET /api/admin/findings
        POST /api/admin/findings/scan
        GET /api/admin/findings/summary
        POST /api/admin/findings/{finding_id}/acknowledge
        GET /api/admin/governance/health
        GET /api/admin/makes-catalogue
        PATCH /api/admin/makes-catalogue
        GET /api/admin/notifications/deliveries
        GET /api/admin/notifications/deliveries/{delivery_id}
        POST /api/admin/notifications/providers/{provider}/test
        GET /api/admin/notifications/settings
        GET /api/admin/notifications/templates
        GET /api/admin/notifications/templates/{event}/{channel}
        POST /api/admin/notifications/templates/{event}/{channel}/preview
        POST /api/admin/notifications/templates/{event}/{channel}/test
        GET /api/admin/onboarding
        GET /api/admin/onboarding/{application_id}
        POST /api/admin/onboarding/{application_id}/decline
        GET /api/admin/onboarding/{application_id}/documents/{document_id}
        POST /api/admin/onboarding/{application_id}/reopen
        POST /api/admin/onboarding/{application_id}/request-info
        GET /api/admin/partner-clients
        PATCH /api/admin/partner-clients/{client_id}
        POST /api/admin/partner-clients/{client_id}/revoke
        GET /api/admin/partner-clients/{client_id}/usage
        GET /api/admin/people
        GET /api/admin/public-submissions
        DELETE /api/admin/public-submissions/{sub_id}
        GET /api/admin/public-submissions/{sub_id}
        POST /api/admin/public-submissions/{sub_id}/deliver
        POST /api/admin/public-submissions/{sub_id}/market-values
        POST /api/admin/public-submissions/{sub_id}/price
        POST /api/admin/public-submissions/{sub_id}/restore
        GET /api/admin/recon-research
        POST /api/admin/recon-research/{item_id}/review
        POST /api/admin/recon-research/{item_id}/withdraw
        GET /api/admin/regional-managers
        POST /api/admin/regional-managers/preview
        GET /api/admin/regional-managers/{user_id}
        GET /api/admin/reports
        GET /api/admin/reports/{name}
        GET /api/admin/reports/{name}/export.csv
        GET /api/admin/reward-redemptions
        POST /api/admin/reward-redemptions/{redemption_id}/fulfill
        POST /api/admin/reward-redemptions/{redemption_id}/reject
        POST /api/admin/rewards/grant
        GET /api/admin/rewards/leaderboard
        GET /api/admin/rewards/users
        GET /api/admin/secrets-register
        POST /api/admin/secrets-register/custom
        DELETE /api/admin/secrets-register/custom/{entry_id}
        PUT /api/admin/secrets-register/custom/{entry_id}
        PUT /api/admin/secrets-register/entries/{entry_id}
        GET /api/admin/staff
        GET /api/admin/stats/deal-outcomes-by-dealer
        GET /api/admin/stats/home-mtd
        GET /api/admin/submissions
        GET /api/admin/submissions/counts
        GET /api/admin/submissions/photos
        DELETE /api/admin/submissions/{sub_id}
        POST /api/admin/submissions/{sub_id}/bimmer-spec
        GET /api/admin/submissions/{sub_id}/market-estimates
        GET /api/admin/submissions/{sub_id}/records
        GET /api/admin/submissions/{sub_id}/vin-history
        GET /api/admin/system-logs
        GET /api/admin/system-logs/export.csv
        GET /api/admin/trash
        GET /api/admin/trash/{trash_id}
        POST /api/admin/trash/{trash_id}/restore
        POST /api/admin/vehicle-specs/reseed
        GET /api/admin/vehicle-specs/status
        POST /api/admin/vehicle-specs/upload-flatfile
        POST /api/admin/vehicle-specs/upload-flatfile/confirm
        POST /api/backups/check
        POST /api/backups/export
        GET /api/backups/logs
        GET /api/backups/overview
        GET /api/backups/pulse
        GET /api/operations/billing/wall
        GET /api/operations/database
        POST /api/operations/diagnostics/{area}
        GET /api/operations/edge
        GET /api/operations/encryption
        GET /api/operations/endpoints
        GET /api/operations/flows
        GET /api/operations/history
        GET /api/operations/incidents
        POST /api/operations/incidents/acknowledge
        GET /api/operations/incidents/{incident_id}/actions
        GET /api/operations/operator-actions/{action_id}
        GET /api/operations/ownership
        GET /api/operations/ownership/unresolved
        GET /api/operations/panels
        POST /api/operations/panels/test-alert
        GET /api/operations/remediation
        GET /api/operations/scan-metrics
        GET /api/operations/security
        GET /api/operations/security/wall
        GET /api/operations/snapshot
        GET /api/operations/thresholds
        GET /api/operations/topology
        POST /api/submissions/{sub_id}/tyre-estimate
        POST /api/submissions/{sub_id}/vehicle-insights
        """),
    # The second factor again when it is more than 10 minutes old.
    "admins, just signed in": (("admin", "security operator"), """
        POST /api/admin/dealers/{dealer_id}/move
        POST /api/admin/dealers/{dealer_id}/password
        POST /api/admin/dealerships/{dealership_id}/users
        PUT /api/admin/notifications/providers/bulksms/credentials
        PUT /api/admin/notifications/providers/postmark/credentials
        PUT /api/admin/notifications/providers/smtp/credentials
        POST /api/admin/notifications/providers/{provider}/check
        DELETE /api/admin/notifications/providers/{provider}/credentials
        PATCH /api/admin/notifications/settings
        DELETE /api/admin/notifications/templates/{event}/{channel}/draft
        PUT /api/admin/notifications/templates/{event}/{channel}/draft
        POST /api/admin/notifications/templates/{event}/{channel}/publish
        POST /api/admin/notifications/templates/{event}/{channel}/restore
        POST /api/admin/onboarding/{application_id}/accept
        POST /api/admin/partner-clients
        POST /api/admin/partner-clients/{client_id}/rotate-key
        POST /api/admin/regional-managers
        PATCH /api/admin/staff/{user_id}
        PUT /api/admin/regional-managers/{user_id}/email
        POST /api/admin/regional-managers/{user_id}/invitation
        PUT /api/admin/regional-managers/{user_id}/status
        POST /api/admin/trash/{trash_id}/purge
        PUT /api/admin/users/{user_id}/dealer-group
        DELETE /api/admin/users/{user_id}/mfa
        PATCH /api/admin/users/{user_id}/permissions
        PATCH /api/admin/users/{user_id}/pricing-agent
        PUT /api/admin/users/{user_id}/regional-scope
        PUT /api/admin/users/{user_id}/security-operator
        """),
    "security operators": (("security operator", STALE), """
        POST /api/admin/ai/chatgpt/complete
        GET /api/helpdesk/staff
        GET /api/operations/thresholds/history
        """),
    "security operators, just signed in": (("security operator",), """
        PUT /api/admin/ai/anthropic/key
        POST /api/admin/ai/anthropic/remove
        POST /api/admin/ai/chatgpt/cancel
        POST /api/admin/ai/chatgpt/disconnect
        POST /api/admin/ai/chatgpt/retry-revoke
        POST /api/admin/ai/chatgpt/start
        PUT /api/admin/ai/settings
        PATCH /api/admin/ava
        POST /api/admin/staff
        POST /api/backups/controls
        POST /api/helpdesk/staff
        PUT /api/helpdesk/staff/{user_id}
        POST /api/operations/alerts/replay-failed
        POST /api/operations/incidents/assign
        POST /api/operations/incidents/close-retired
        POST /api/operations/incidents/retire-stopped
        PATCH /api/operations/ownership
        POST /api/operations/ownership/orders/release
        POST /api/operations/ownership/reports/{report_id}/attach
        POST /api/operations/ownership/reports/{report_id}/dismiss
        POST /api/operations/ownership/reports/{report_id}/put-back
        POST /api/operations/queries/{pid}/stop
        POST /api/operations/security/addresses/{ip}/block
        POST /api/operations/security/addresses/{ip}/release
        POST /api/operations/security/approvals
        POST /api/operations/security/events/{event_id}/close
        POST /api/operations/security/users/{user_id}/{action}
        POST /api/operations/switches/{name}
        PATCH /api/operations/thresholds
        """),
    "the operator the server names, just signed in": (("security operator",), """
        PUT /api/operations/running-costs
        """),
    "the operator the server names": (("security operator", STALE), """
        GET /api/operations/running-costs
        """),
}
ROUTES = {route.strip(): callers for callers, routes in ACCESS.values() for route in routes.strip().splitlines()}
# Not called as those let in: there is nothing here for them, and why. The features' own tests open these.
NOTHING_HERE = {
    "GET /api/ads/images/{image_hash}": "no advertising image in the fixture",
    "GET /api/inspection/recordings/{recording_id}": "nothing recorded",
    "GET /api/submissions/{sub_id}/recordings/{recording_id}": "nothing recorded",
    "GET /api/helpdesk/tickets/{tid}/attachments/{eid}": "a ticket without a screenshot",
    "GET /api/submissions/{sub_id}/people/{user_id}/photos/{digest}": "no picture with this link",
    "GET /api/kredo/cartrust/pdf/{submission_id}": "the report holds no data",
    "GET /api/submissions/{sub_id}/outside-confirmation": "not sold outside",
    "DELETE /api/auth/mfa/totp": "no authenticator app set up",
    "DELETE /api/auth/passkeys/{passkey_id}": "no passkey set up",
    "DELETE /api/auth/devices/{device_id}": "these sign-ins are not listed devices",
    "PATCH /api/auth/me": "details are changed by TradeApp",
    "POST /api/admin/vehicle-specs/reseed": "loads the whole vehicle catalogue again",
}
# These tell a stranger what they tell everyone whose copy is out of date.
CHANGED = {"POST /api/submissions/{sub_id}/external-covers/{cover_id}", "POST /api/submissions/{sub_id}/outside-confirmation",
           "PUT /api/external-dealers/{contact_id}", "PUT /api/recon/rates/{rate_id}", "DELETE /api/recon/rates/{rate_id}"}

# One of dealership B's records for each kind of id, by the word before it in the path. seed() adds those the app makes.
IDS = {"submissions": SUB_B, "saved-cars": SUB_B, "views": SUB_B, "actuals": SUB_B, "status": SUB_B, "pdf": SUB_B,
       "stock": "stock-b", "suppliers": "sup-b", "vin-reports": "vro-b", "request": "req-b", "scan-links": "scan-b",
       "events": "push-b", "invoices": "inv-b", "covers": "cov-b", "people": "ub", "users": "ub", "dealers": "ub", "staff": "hd1",
       "regional-managers": "reg", "dealerships": "DB", "dealer-groups": "G", "clients": "dlr-DB", "payers": "dlr-DB",
       "credits": "dlr-DB", "partner-clients": "pc-b", "onboarding": str(uuid.UUID(int=7)), "reports": "bmw_options",
       "audit": "submissions",
       "attachments": "e" * 32, "recordings": "e" * 32, "images": "e" * 40, "passkeys": "pk-b", "devices": "fam-b",
       "reconditioning": "0", "{index}": "0", "ads": "1", "providers": "postmark", "templates": "cover.received",
       "{channel}": "email", "photo": "front", "outside-guest": "exchange", "vin-lookup": "WVWZZZ1KZAW000002",
       "valuation": "FB-P-000001", "queries": "1", "addresses": "8.8.8.8", "{action}": "sign-out", "diagnostics": "operations"}
IDS.update(dict.fromkeys((  # admins only, and turned away by role before anything is looked up
    "public-submissions", "custom", "{entity_id}", "verification-documents", "deliveries", "documents", "trash", "incidents",
    "operator-actions", "findings", "recon-research", "reward-redemptions", "switches", "entries", "requests", "payments"), "none"))
# What each required part of a query is asked for: dealership B again, where it names a record.
QUERY = {"ids": SUB_B, "id": SUB_B, "dealership_id": "DB", "make": "VW", "model": "Polo", "year": 2020, "source": "autotrader",
         "mode": "notes", "kind": "id", "panel": "Bonnet", "revision": 1, "condition_revision": 0,
         "advert": "https://www.autotrader.co.za/car-for-sale/ford/ranger/raptor/1234567"}
CONTACT = {"name": "West Motors", "person": "Test Buyer", "email": "buyer@example.org", "mobile": "0821234567", "permission": True}
PERSON = {"first_name": "New", "last_name": "Person", "email": "new@example.org", "password": "Correct-Horse-2",
          "reason": "Access test"}
PRICE = {"operation": "body_spray", "repairer": "independent", "as_of": NOW.date().isoformat()}
RATE = {**PRICE, "low": 1000, "high": 1800, "source": "dealer"}
NO_LINK = {"token": "0" * 64}
TICKET = {"category": "bug", "subject": "Unusual image", "message": "Access test"}
# Bodies that get past validation where test_tenancy.bodies' minimal one does not, so the endpoint's own check answers.
BODIES = {
    "POST /api/access-requests/reply": {**NO_LINK, "action": "read"},
    "POST /api/access-requests/draft/documents/delete": {**NO_LINK, "id": "0" * 32},
    "POST /api/access-requests/reply/documents/delete": {**NO_LINK, "id": "0" * 32},
    "POST /api/auth/download-grant": {"path": f"/api/submissions/{SUB_B}/valuation.pdf"},
    "POST /api/drafts/checkpoint": {"data": {}, "create_key": "access-test"},
    "POST /api/support/feedback": {"message": "Access test"},
    "POST /api/recon/status": {"ids": ["0" * 64]},
    "POST /api/submissions/{sub_id}/condition": {
        "revision": 0, "overall_condition": "Good", "service_history": "No Service History", "mechanical_condition": 6,
        "cosmetic_condition": 6, "interior_condition": 6, "history_condition": 6},
    "POST /api/vehicles/vin-check": {"vin": "WVWZZZ1KZAW000002", "make": "VW", "model": "Polo", "year_of_production": 2020},
    "POST /api/recon/rates": RATE,
    "PUT /api/recon/rates/{rate_id}": {**RATE, "high": 2000, "revision": 1},
    "PUT /api/recon/actuals/{submission_id}/{index}": {**PRICE, "amount": 1200, "invoice": "INV-1", "condition_revision": 0,
                                                         "revision": 0},
    "POST /api/external-dealers": CONTACT,
    "PUT /api/external-dealers/{contact_id}": {**CONTACT, "version": "other"},
    "POST /api/submissions/{sub_id}/external-covers": {"amount": 100000, "send": False, "contact": CONTACT},
    "POST /api/submissions/{sub_id}/external-covers/{cover_id}": {"action": "remove", "revision": "other"},
    "POST /api/helpdesk/tickets": TICKET,
    "POST /api/helpdesk/tickets/{tid}": {"version": 1, "message": "Support follow-up"},
    "POST /api/helpdesk/tickets/{tid}/issue": {"version": 1, "title": "Unexpected refresh",
                                               "description": "Refresh closes the preview."},
    "POST /api/kredo/tu-values": {"submission_id": SUB_B},
    "POST /api/kredo/vin-history": {"submission_id": SUB_B, "vin": "WVWZZZ1KZAW000002"},
    "POST /api/submissions/{sub_id}/reports": {"type": "bmw_options"},
    "POST /api/submissions/{sub_id}/covers": {"price_zar": 100000},
    "POST /api/billing/credits/requests": {"bundle_id": "none"},
    "POST /api/admin/staff": PERSON,
    "POST /api/admin/dealerships/{dealership_id}/users": {**PERSON, "dealer_info": {**PERSON, "phone": "0821234567"}},
    "POST /api/admin/trash/{trash_id}/purge": {"reason": "Access test"},
    "PATCH /api/cover/saved-searches/{sid}": {"alerts": True},
    "POST /api/admin/regional-managers": {"group_id": "G", **{k: PERSON[k] for k in ("first_name", "last_name", "email")}},
    "POST /api/admin/regional-managers/{user_id}/invitation": {"scope_version": 0},
    "PUT /api/admin/regional-managers/{user_id}/email": {"email": PERSON["email"], "scope_version": 0},
    "POST /api/helpdesk/staff": {**PERSON, "role": "helpdesk_agent"},
}


def every_route(app):
    """Everything the app answers, as "METHOD /path": API routes, plain routes, mounted apps and websockets."""
    def walk(routes, prefix=""):
        for r in routes:
            kind = type(r).__name__
            if kind == "_IncludedRouter":  # FastAPI keeps an included router as one entry
                yield from walk(r.original_router.routes, prefix + (r.include_context.prefix or ""))
            elif getattr(r, "routes", None):  # a mounted app
                yield from walk(r.routes, prefix + r.path)
            else:  # a websocket, or a mount without routes (files), has no methods: its kind stands in for one
                for method in (getattr(r, "methods", None) or {kind}) - {"HEAD"}:
                    yield f"{method} {prefix}{r.path}"
    return set(walk(app.routes))


def whole_app(monkeypatch):
    """The real app, with the parts that are off by default switched on."""
    _config_env()
    import server  # before billing is on below: the shared app would keep its routes for every later test
    for name, value in {"BILLING_ENABLED": "true", "LAGO_API_URL": "https://lago.test", "LAGO_API_KEY": "test",
                        "LAGO_WEBHOOK_HMAC_KEY": "test-key", "KREDO_CALLBACK_SECRET": "test-key", "KREDO_API_KEY": "test",
                        "KREDO_USERNAME": "test", "KREDO_PASSWORD": "test",
                        "OPENAI_INSPECTION_API_KEY": "test", "REWARDS_ENABLED": "true", "PUBLIC_VALUATION_ENABLED": "true",
                        "TRADING_DESK_ENABLED": "true", "COST_OWNER_USER_ID": "op"}.items():
        monkeypatch.setenv(name, value)
    from billing import install
    from fastapi import FastAPI
    from routes import inspection
    from services import kredo_client
    monkeypatch.setattr(kredo_client, "_client", None)
    monkeypatch.setattr(inspection, "enabled", lambda: True)
    app = FastAPI(openapi_url=None)
    assert install(app, set())  # server.py adds billing only when it is on as the process starts
    app.mount("", server.app)
    for module in list(sys.modules.values()):  # limits and caches held in memory: thousands of calls must not reach the next test
        if os.path.dirname(server.__file__) in (getattr(module, "__file__", None) or "").partition(".venv")[0]:
            for name, value in list(vars(module).items()):
                if name.startswith("_") and type(value) in (dict, set, deque, OrderedDict):
                    monkeypatch.setattr(module, name, copy.copy(value))
    return app


OUTBOUND = contextvars.ContextVar("outbound", default=None)


def refuse_network(monkeypatch):
    """Nothing leaves this machine: every attempt is refused, and noted against the request that made it."""
    def note(host):
        if (seen := OUTBOUND.get()) is not None:
            seen.append(host)

    async def no_async(self, request):
        note(request.url.host)
        raise httpx.ConnectError("no network in tests", request=request)

    def no_sync(self, request):
        note(request.url.host)
        raise httpx.ConnectError("no network in tests", request=request)

    look_up = socket.getaddrinfo

    def local_only(host, *args, **kwargs):  # storage, mail and anything else that opens its own connection
        if host not in ("127.0.0.1", "localhost", "::1", None, *re.findall(r"@([^:/]+)", os.environ["DATABASE_URL"])):
            note(host)
            raise OSError("no network in tests")
        return look_up(host, *args, **kwargs)
    monkeypatch.setattr(httpx.AsyncHTTPTransport, "handle_async_request", no_async)
    monkeypatch.setattr(httpx.HTTPTransport, "handle_request", no_sync)
    monkeypatch.setattr(socket, "getaddrinfo", local_only)


class World:
    """The app, the people and dealership B's records, which are put back after any call that changed them."""
    KEPT = ("users", "dealerships", "dealer_groups", "submissions", "stock_items", "suppliers", "submission_drafts",
            "vin_report_orders", "report_orders", "cover_offers", "helpdesk_tickets", "saved_searches", "scan_links", "push_events",
            "outside_contacts", "outside_sales", "session_families", "partner_api_clients", "billing_invoices", "billing_holds",
            "recon_costs")

    def __init__(self, app, db):
        import server
        self.db, self.headers, self.ids, self.bodies = db, {"nobody": {}, "garbage": auth("not.a.token")}, dict(IDS), bodies()
        self.queries = {f"{method.upper()} {path}": {p["name"]: QUERY[p["name"]] for p in op.get("parameters", ())
                                                     if p["in"] == "query" and p.get("required")}
                        for path, ops in server.app.openapi()["paths"].items() for method, op in ops.items()}
        self.api = httpx.AsyncClient(transport=httpx.ASGITransport(app=app, raise_app_exceptions=False), base_url="http://t")

    async def keep(self):
        for name in self.KEPT:
            await self.db[name].count_documents({})  # makes sure its table exists
        self.tables = [(t, f'{t[:-1]}__kept"') for t in (self.db[name]._tbl for name in self.KEPT)]
        for table, kept in self.tables:
            await self._sql(f"CREATE TABLE {kept} AS SELECT seq, _id, raw, doc FROM {table}")

    async def changed(self):
        """The kept tables that no longer hold what they held."""
        return [t for t, kept in self.tables if await self._sql(
            f"SELECT count(*) FROM {t} t FULL JOIN {kept} k ON k._id = t._id WHERE t.raw IS DISTINCT FROM k.raw") != 0]

    async def restore(self):
        from billing import suspension
        suspension.forget()
        for table, kept in self.tables:
            await self._sql(f"DELETE FROM {table} t WHERE NOT EXISTS (SELECT 1 FROM {kept} k WHERE k._id = t._id)")
            await self._sql(f"INSERT INTO {table} AS t (seq, _id, raw, doc) SELECT seq, _id, raw, doc FROM {kept} ON CONFLICT (_id) "
                            "DO UPDATE SET raw = excluded.raw, doc = excluded.doc WHERE t.raw IS DISTINCT FROM excluded.raw")

    async def _sql(self, query):
        async with (await self.db.client._pool.get()).acquire() as conn:
            return await conn.fetchval(query)

    def url(self, path, twist=str):
        """The path with one of dealership B's ids for each part (a KeyError here: say which in IDS)."""
        parts = path.split("/")
        for i, part in enumerate(parts):
            if part.startswith("{"):
                before = path.split("/")[i - 1]
                name, _, rest = part.partition("}")
                parts[i] = twist(self.ids[name + "}" if before.startswith("{") else before]) + rest
        return "/".join(parts)

    async def call(self, route, who, twist=str):
        method, path = route.split()
        body = BODIES.get(route) or self.bodies.get((method, path)) or {}
        OUTBOUND.set(seen := [])
        r = await self.api.request(method, self.url(path, twist), headers=self.headers[who], params=self.queries.get(route),
                                   json=None if method == "GET" else body)
        return SimpleNamespace(status=r.status_code, text=r.text, outbound=sorted(set(seen)))


async def seed(world):
    """One person of each kind, and dealership B's records: its own through the app, as its people make them."""
    import server
    db = world.db
    await seed_b(db)
    password = (await db.users.find_one({"id": "ub"}))["password_hash"]
    for who, person in PEOPLE.items():
        email = person["id"] + "@example.com"
        await db.users.update_one({"id": person["id"]}, {"$set": {
            "active": True, "password_hash": password, "email": email, "company_info": {"company_name": "Test Motors"}, **person}},
            upsert=True)
        world.headers[who] = auth(server.sign_token(
            person["id"], email, person["role"], password, amr=("pwd", "otp"), ttl=-60 if who == "expired" else None,
            auth_time=(NOW - timedelta(hours=2)).timestamp() if who == STALE else None))
        if person.get("dealership_id"):  # asks for dealership B by name: only its own and its group's people may choose it
            world.headers[who]["X-Dealership-Id"] = "DB"
    await db.dealerships.insert_one({"id": "DC", "name": "C Motors"})
    await db.dealer_groups.insert_one({"id": "G", "name": "Group", "dealership_ids": ["DB", "DC"]})
    await db.vin_report_orders.update_one({"id": "vro-b"}, {"$set": {"request_id": "req-b"}})
    await db.cover_offers.update_one({"id": "cov-b"}, {"$set": {"price_zar": 1000, "status": "active", "created_at": AGO}})
    await db.scan_links.insert_one({"id": "scan-b", "user_id": "ub", "dealership_id": "DB", "status": "scanned",
                                    "disc": {"vin": MARK}, "created_at": AGO, "expires_at": SOON})
    await db.push_events.insert_one({"id": "push-b", "user_ids": ["ub"], "data": {"title": MARK, "dealership_id": "DB"}})
    await db.billing_invoices.insert_one({"id": "inv-b", "payer": "dlr-DB", "state": "open", "number": MARK, "total_cents": 100,
                                          "issuing_date": "2026-12-01", "due_date": "2026-12-07", "lines": [], "pdf_at": AGO})
    await db.billing_invoice_pdfs.insert_one({"id": "inv-b", "pdf": {"pdf_b64": ""}})

    async def made(path, who, body):
        r = await world.api.post(path, headers=world.headers[who], json=body)
        assert r.status_code < 300, (path, r.text)
        return r.json()
    world.ids["drafts"] = (await made("/api/drafts", "dealer", {"data": {"note": MARK}}))["draft"]["id"]
    world.ids["tickets"] = (await made("/api/helpdesk/tickets", "dealer", {**TICKET, "message": MARK}))["id"]
    contact = await made("/api/external-dealers", "manager", {**CONTACT, "name": MARK})
    world.ids["external-dealers"] = contact["id"]
    world.ids["external-covers"] = (await made(f"/api/submissions/{SUB_B}/external-covers", "manager", {
        "amount": 100000, "send": False, "contact_id": contact["id"], "contact_version": contact["version"]}))["id"]
    saved = await made("/api/cover/saved-searches", "manager", {"name": MARK, "filters": {}})
    world.ids["saved-searches"] = saved["saved_search"]["id"]
    world.ids["rates"] = (await made("/api/recon/rates", "manager", {**RATE, "reference": MARK}))["rates"][0]["id"]
    await made(f"/api/submissions/{SUB_B}/covers", "cover agent", {"price_zar": 100000})
    photos = await world.call("GET /api/submissions/{sub_id}/media", "dealer")
    world.ids["photos"] = re.search(r"/photos/([0-9a-f]+)", photos.text)[1]


def refused(route, who, r):
    """Whether the answer keeps this caller out, saying nothing of the record."""
    if route == "GET /api/changes" and who in NOT_SIGNED_IN:  # answers from memory; an ended sign-in only hears "ask again"
        return r.status == 401 or r.text == '{"version":null}'
    if ROUTES[route] == ():
        right = (401, 403, 404, 410)
    elif who in NOT_SIGNED_IN:
        right = (401,)
    elif who == STALE and "security operator" in ROUTES[route]:
        right = (403, 428)  # asked for the second factor again, before anything is looked up
    else:
        right = (403, 404, 409) if route in CHANGED else (403, 404)
    return r.status in right and MARK not in r.text and not r.outbound


def test_every_endpoint_is_listed(monkeypatch):
    listed = [r.strip() for _, routes in ACCESS.values() for r in routes.strip().splitlines()]
    assert len(listed) == len(set(listed)), "an endpoint is listed twice"
    routes = every_route(whole_app(monkeypatch)) - {"GET /{full_path:path}"}  # the web app's pages, where it is built in
    assert not routes - set(listed), f"say who may call these, in ACCESS: {sorted(routes - set(listed))}"
    assert not set(listed) - routes, f"no longer in the app, so take them out of ACCESS: {sorted(set(listed) - routes)}"


def test_only_those_listed_get_in(monkeypatch):
    refuse_network(monkeypatch)
    app = whole_app(monkeypatch)

    async def scenario(_api, _tokens, db):
        import governance
        from routes import backup_noc
        monkeypatch.setattr(governance, "_db", db)
        monkeypatch.setattr(backup_noc, "primary", db)
        world = World(app, db)
        await seed(world)
        await world.keep()
        wrong = []
        for route, let_in in ROUTES.items():  # first everyone who must be kept out: nothing may change
            for who in CALLERS:
                if who in let_in:
                    continue
                r = await world.call(route, who)
                if not refused(route, who, r):
                    wrong.append(f"{route}: {who} got {r.status} {r.text[:120]} {r.outbound or ''}")
                elif r.status in (404, 409) and "{" in route:  # "not found" reads the same for a record that never was
                    never = await world.call(route, who, lambda v: re.sub("[0-9a-f]", "0", v))
                    if (never.status, never.text) != (r.status, r.text):
                        wrong.append(f"{route}: {who} can tell a real record: {r.text[:80]} / {never.status} {never.text[:80]}")
        changed = await world.changed()
        for route in sorted(ROUTES, key=lambda r: "GET POST PATCH PUT DELETE".index(r.split()[0])):  # then those it is for
            for who in ROUTES[route] if route not in NOTHING_HERE else ():
                r = await world.call(route, who)
                # SD-7: a cover agent sees whose car it is, by the dealership's present name (#1499). Nothing else.
                text = r.text.replace(f'"company_name":"{MARK} Motors"', "") if who == "cover agent" else r.text
                if who in OUTSIDERS and MARK in text:
                    wrong.append(f"{route}: {who} is shown a record of dealership B")
                if r.status in (401, 403, 500) or (r.status in (404, 410) and who not in ADMINS):  # an admin is let in by role alone
                    wrong.append(f"{route}: {who} should get in: {r.status} {r.text[:120]}")
                if not route.startswith("GET") and r.status < 300:
                    await world.restore()
        await world.api.aclose()
        return wrong, changed

    wrong, changed = run(monkeypatch, scenario)
    assert not wrong, "\n" + "\n".join(wrong)
    assert not changed, f"someone kept out changed {changed}"
