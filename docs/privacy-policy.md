# Privacy Policy — TradeAPP

**Effective date:** 8 October 2026
**Last updated:** 28 December 2026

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
- Where your device was when you loaded a vehicle (its exact location, how accurate that is, and the time), if you allow it. We read it only while you load a new vehicle, never in the background. If you save the vehicle as a draft, its location is kept with the draft until the draft is sent or deleted. Only TradeAPP staff can see it; other dealers can't. If staff open it on a map, the location is sent to Google Maps. If you don't allow it, you can still load the vehicle
- Associated owner details only where the dealer explicitly captures them for roadworthy or ownership reports (plate number, mileage, owner ID for ownership reports)

### 3.3 Billing and transaction data
TradeAPP does not currently take payments, hold card details or keep wallet balances. We keep your dealership's invoice details (see 3.1) so they can be printed on documents. If a billing service is added, this policy will be updated before it starts.

### 3.4 Usage data
- Login timestamps, actions taken in the app, features used
- Device model, operating system version, app version
- IP address and approximate location (for security logging)

### 3.5 Third-party VIN report data
When you order a VIN report (factory options, ownership, accident history or service history), we pass the VIN and (where required) plate number to the vehicle data provider for that report. The provider returns vehicle data which we store and display to you.

### 3.6 Communications
- Support emails you send us
- Push notification tokens (for in-app alerts)
- Your mobile number, where you ask for a link by SMS or choose WhatsApp alerts

## 4. How we use this information

- **Service delivery** — valuations, submissions, VIN reports, deal tracking, stock management
- **Vehicle location** — checking that the province given for a vehicle is correct
- **Invoice details** — printing your dealership's invoice details on documents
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
| **Neon** | Primary database, including uploaded photos, licence disc scans and PDF reports | All data held in TradeAPP | Germany (Frankfurt) |
| **Railway** | Hosting of the TradeAPP server | All data passing through the server | Netherlands (Amsterdam) |
| **Cloudflare** | Hosting of the web app; network security and traffic routing in front of the app; bot checks on public forms | IP address, browser and request details, and the content of requests that pass through it | Global network (region as configured by the provider) |
| **Postmark** | Transactional email delivery | Name, email address, email content | Region as configured by the provider |
| **BulkSMS** | SMS delivery (a link to scan a licence disc with your phone) | Mobile number, message text | Region as configured by the provider |
| **Meta (WhatsApp)** | WhatsApp alerts you choose to receive | Mobile number, name, vehicle description | USA (region as configured by the provider) |
| **Apple, Google (Firebase) and your web browser's push service** | Push notifications | Device push token, notification content | USA (region as configured by the provider) |
| **Google** | Text and image processing provider (licence disc reading) | Licence disc photos (the vehicle details printed on the disc) | USA (region as configured by the provider) |
| **OpenAI or Anthropic** (one at a time, as chosen by TradeAPP) | Text processing provider (market estimates, tyre estimates, recall guidance, advert copy) | Vehicle details only (VIN, make, model, year, mileage, condition, specification, market values, vehicle report findings) | USA (region as configured by the provider) |
| **Vehicle data providers** | VIN reports (ownership, accident history, factory options, service history) and vehicle values | VIN, plate, make, model, year | South Africa, Netherlands, United Kingdom |

### 5.2 Legal disclosures
We may disclose data if compelled by South African law, a court order, or to protect the rights, property or safety of TradeAPP, our users, or the public.

### 5.3 Business transfers
If TradeAPP is sold or restructured, data may transfer to the new entity under this same Privacy Policy.

## 6. International transfers of personal information

Some of our processors are located outside South Africa or process data outside it: Neon (Germany), Railway (Netherlands), Cloudflare (global network), Postmark, Meta, Apple, Google, OpenAI, Anthropic, and some vehicle data providers. In line with POPIA Section 72, we only transfer personal information to countries that:
- Have substantially similar data protection laws, OR
- Where the processor is bound by binding corporate rules / adequate safeguards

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
| Location (while using the app) | Saving where a vehicle was loaded, only while you load it |
| Photo library | Uploading existing vehicle photos |
| Notifications | Pricing updates, deal status changes, account alerts |

You can revoke any of these permissions in iOS Settings → TradeAPP at any time without losing core functionality (except camera/photo-dependent features).

## 13. Changes to this policy

We may update this policy from time to time. Material changes will be announced in-app and via email at least 14 days before taking effect. Continued use after the effective date means you accept the updated policy.

## 14. Contact

- **Email:** `dave@fourbuy.co.za`
- **Information Officer:** David Reid
- **Information Regulator (SA):** https://inforegulator.org.za
