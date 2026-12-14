# Notification mockups · #866

These [design proposals](../../architecture/notifications-architecture.md) run locally with fictional data. Open either HTML file directly from a checkout. All choices reset on reload. No message, provider connection or credential entry is available.

## Dealer profile

[Dealer notifications](dealer-notifications.html) uses the Car Feed Night fonts and logo from the adjacent prototype. The example shows a manager with a verified mobile. Switch SMS off to clear the optional SMS selections. Turning it back on leaves individual choices off. The change-number example pauses SMS until the user verifies the new number and chooses whether to opt in. Cancel returns to the original number.

![Notification choices on desktop](dealer-1440.webp)

[Phone](dealer-390.webp) · [Phone while changing the number](dealer-verify-390.webp)

## Admin cockpit

[Admin notifications](admin-notifications.html) uses local page anchors for navigation. Provider settings, test sends and templates are illustrations. Email goes through the owner's outgoing mail server (SMTP); SMS through BulkSMS. No real password or key can be entered. The mail server panel closes with Cancel or Escape.

| View | Desktop | Phone |
|---|---|---|
| Acceptance, delivery rate and estimated spend | [Overview](admin-overview-1440.webp) | |
| Provider health, key source and limits | [Channels](admin-channels-1440.webp) | [Channels](admin-channels-390.webp) |
| Mail server settings and connection check | [Key panel](admin-install-key-1440.webp) | [Key panel](admin-install-key-390.webp) |
| Wording, sample preview and text length | [Templates](admin-templates-1440.webp) | |
| Delivery outcomes and recovery | [Log](admin-delivery-log-1440.webp) | [Log](admin-delivery-log-390.webp) |

In the delivery log select **New cover** to see an SMS with uncertain acceptance. Retry is unavailable. Select **Weekly summary** for a confirmed pre-submission failure. A retry requires eligibility checks, a reason and identity confirmation. The examples illustrate the decision, without sending anything.

## Layout and interaction checks

Chromium checks at 320, 390, 701, 820, 1024 and 1440 pixels cover both dealer states and the five admin views. Phone layouts retain locked-channel explanations and place delivery details above the stacked records. Check alerts, consent, cancellation, key-panel keyboard dismissal and the two recovery outcomes when revising the mockups.
