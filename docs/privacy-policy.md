# Privacy Policy — TradeAPP

**Effective date:** 8 October 2026
**Last updated:** 8 October 2026

## 1. Who we are

TradeAPP is a vehicle valuation and dealer management platform.

- **Operator:** TradeAPP (business registration number: TBC)
- **Platform:** TradeAPP (iOS app + web app at `https://www.tradeapp.co.za`)
- **Contact:** `dave@fourbuy.co.za`
- **Information Officer:** David Reid

This policy describes how we collect, use, store, and share your personal information when you use TradeAPP. We handle personal information in line with the **Protection of Personal Information Act, 2013 (POPIA)**.

## 2. Who this policy applies to

- **Dealership users** — admins, pricing agents, and regular dealers who log into TradeAPP to value, buy, and sell vehicles.
- **Dealership customers** — individuals whose vehicle data is submitted into TradeAPP by a dealer (for valuations, resale, or roadworthy verification).
- **Website visitors** — anyone who browses the public pages of `www.tradeapp.co.za`.

## 3. Information we collect

### 3.1 From dealership users (your dealer account)
- Full name, email address, phone number, dealership name and address
- Password (stored as a one-way hash — we never see your actual password)
- Role (admin / dealer / managerial dealer)
- Dealership billing details (banking info, VAT number)
- Profile photo (optional)

### 3.2 Vehicle submission data
- Licence disc contents: VIN, Register Number, Licence Number, Make, Model, Engine Number, Year, Expiry Date
- Vehicle photos uploaded by the dealer
- Odometer / mileage, condition notes, pricing requests
- Associated owner details only where the dealer explicitly captures them for roadworthy or CarTrust reports (plate number, mileage, owner ID for CarTrust)

### 3.3 Billing and transaction data
- Wallet balance, credit/debit history
- Invoices and statements
- Payment records (if you pay via Stripe, Stripe stores card details — we only see masked card metadata and transaction IDs)

### 3.4 Usage data
- Login timestamps, actions taken in the app, features used
- Device model, operating system version, app version
- IP address and approximate location (for security logging)

### 3.5 Third-party VIN report data
- When you order a VIN report (Outvin, Kredo CarTrust, Kredo VIN History, Land Rover OSH), we pass the VIN and (where required) plate number to the relevant vendor. The vendor returns vehicle data which we store and display to you.

### 3.6 Communications
- Support emails you send us
- Push notification tokens (for in-app alerts)

## 4. How we use this information

- **Service delivery** — valuations, submissions, VIN reports, deal tracking, stock management
- **Billing** — invoicing, wallet management, payments
- **Account management** — authentication, role-based access, security
- **Platform improvement** — understanding usage patterns to improve features
- **Legal compliance** — tax records, consumer protection, dispute resolution
- **Communication** — service updates, account notices, support responses

We **do not** use your data for third-party advertising, cross-site tracking, or sell your personal information to anyone.

## 5. How we share this information

### 5.1 Service providers (processors)
We use the following third-party processors. Each handles only the data strictly needed to perform their service:

| Processor | Role | Data processed | Location |
|---|---|---|---|
| **Cloudinary** | Hosting of older vehicle photos and PDF reports only (no new uploads; being moved to our own storage) | Vehicle photos, PDF reports | USA (Cloudinary data centres) |
| **Stripe** | Payment processing | Masked card data, transaction records | USA / EU |
| **Resend** | Transactional email delivery | Email address, email content | USA / EU |
| **Kredo (Pty) Ltd** | VIN reports (CarTrust, VIN History, Vehicle Values) | VIN, plate, make, model, year | South Africa |
| **Outvin** | VIN OEM factory decode | VIN | Netherlands |
| **Jaguar Land Rover (OSH portal)** | Land Rover service history lookups | VIN | United Kingdom |
| **Text and image processing providers** | Licence disc text reading, vehicle descriptions | Licence disc photos, vehicle details (make, model, year, mileage, condition) | USA |
| **MongoDB (via Emergent cloud infrastructure)** | Primary database | All operational data | Google Cloud Platform, us-central1 region (Council Bluffs, Iowa, USA) |

### 5.2 Legal disclosures
We may disclose data if compelled by South African law, a court order, or to protect the rights, property or safety of TradeAPP, our users, or the public.

### 5.3 Business transfers
If TradeAPP is sold or restructured, data may transfer to the new entity under this same Privacy Policy.

## 6. International transfers of personal information

Some of our processors (Cloudinary, Stripe, Resend, Outvin, Jaguar Land Rover, our text and image processing providers) are located outside South Africa. In line with POPIA Section 72, we only transfer personal information to countries that:
- Have substantially similar data protection laws, OR
- Where the processor is bound by binding corporate rules / adequate safeguards, OR
- Where you have consented to the transfer (by using the service)

## 7. How long we keep your information

| Data type | Retention period |
|---|---|
| Active account data | For the life of your account |
| Vehicle submissions | 5 years after submission (tax + audit) |
| Billing + invoices | 7 years (SARS requirement) |
| Support tickets | 2 years after resolution |
| Login + usage logs | 12 months |
| Deleted accounts | Soft-deleted for 30 days, then anonymised / purged |

## 8. Your rights under POPIA

You have the right to:
- **Access** — request a copy of the personal information we hold about you
- **Correct** — ask us to fix inaccurate or incomplete information
- **Delete** — ask us to delete your account and associated personal data (subject to legal retention requirements above)
- **Object** — object to processing in specific circumstances
- **Lodge a complaint** with the **Information Regulator** (South Africa) at https://inforegulator.org.za if you believe we've mishandled your data

To exercise any of these rights, email `dave@fourbuy.co.za`. We respond within 30 days.

## 9. Children

TradeAPP is a business-to-business platform intended for licensed vehicle dealerships. We do not knowingly collect personal information from children under 18. If you believe a child has provided us with information, email us and we will remove it.

## 10. Security

We implement reasonable technical and organisational safeguards:
- Passwords hashed with industry-standard algorithms (never stored in plain text)
- All API traffic over HTTPS/TLS 1.2+
- JWT-based authentication with 2-hour token expiry
- Role-based access controls
- Regular security review of third-party dependencies
- Encrypted backups

No system is perfectly secure. If a data breach materially affects your personal information, we will notify you and the Information Regulator in line with POPIA Section 22.

## 11. Cookies and local storage

TradeAPP's web app uses:
- **Local storage** — to hold your authentication token so you stay logged in
- **Essential session cookies** — for login and security

We do **not** use advertising cookies, cross-site tracking, or third-party analytics on the dealer-facing portions of the platform.

## 12. Permissions requested by the iOS app

| Permission | Why we ask |
|---|---|
| Camera | Scanning licence disc barcodes and taking vehicle photos |
| Photo library | Uploading existing vehicle photos |
| Notifications | Pricing updates, deal status changes, account alerts |

You can revoke any of these permissions in iOS Settings → TradeAPP at any time without losing core functionality (except camera/photo-dependent features).

## 13. Changes to this policy

We may update this policy from time to time. Material changes will be announced in-app and via email at least 14 days before taking effect. Continued use after the effective date means you accept the updated policy.

## 14. Contact

- **Email:** `dave@fourbuy.co.za`
- **Information Officer:** David Reid
- **Information Regulator (SA):** https://inforegulator.org.za
