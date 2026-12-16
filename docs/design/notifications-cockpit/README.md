# Notifications cockpit screen · design and app side by side · #866

Each image shows the [admin mockup](../notifications-mockups/admin-notifications.html) on the left and the built screen on the right, at the same size. The app ran against a local scratch database with fictional settings and messages. No real server, password or recipient was used.

| View | 1440 × 900 | 1280 × 720 | 1024 × 768 |
|---|---|---|---|
| Channels and providers | [image](channels-1440x900.webp) | [image](channels-1280x720.webp) | [image](channels-1024x768.webp) |
| Mail server settings panel | [image](install-key-1440x900.webp) | [image](install-key-1280x720.webp) | [image](install-key-1024x768.webp) |
| Delivery log with one message open | [image](delivery-log-1440x900.webp) | [image](delivery-log-1280x720.webp) | [image](delivery-log-1024x768.webp) |

Two app-only views (the mockup draws neither):

- [Day mode with sending paused, 1440 × 900](day-paused-1440x900.webp). Every colour on the screen comes from the cockpit's Day and Night palette, so the paused banner, notes, switches and panel backdrop read in both modes.
- [Collapsed menu, scrolled, with a label on hover, 1280 × 720](menu-collapsed-1280x720.webp).

The cockpit runs only on wide web screens, 1024 pixels and up, like every other cockpit screen. Narrower windows and phones get the phone admin app instead. So 1024 × 768 is the narrowest cockpit size, and it takes the place of the mockup's 390-pixel phone views.

## Differences from the mockup

Each difference is deliberate. It comes from what the stage 1 server offers.

- **Overview and Templates tabs, and the Limits card: left out.** The server has no figures, templates or limits yet. They arrive in later stages.
- **Sending card added in place of Limits.** The server can already pause all sending, and an admin needs that switch.
- **SMS details.** The mockup shows a sender number, delivery reports and quiet-hours wording. Stage 1 has none of these, so the card shows the token, the source and the last check. The SMS description says what stage 1 actually does.
- **No separate provider switch.** Each channel has one account, so the channel switch is the only switch.
- **Check connection.** This button appears when the last check did not pass. Only a passing check lifts a suspension.
- **Use the Railway settings.** A button in the "one account" note makes the confirmed switch the note describes.
- **Port and security.** The mockup has one field that reads "587 · STARTTLS (465 · TLS also allowed)". The app shows two choices: 587 with STARTTLS, or 465 with TLS. These are the only pairs the server accepts.
- **Delivery log.**
  - There is no Dealership column, no "All dealerships" or "Today" filter, and no count of uncertain messages on the tab. The log holds no dealership, and these filters have no server support.
  - The detail panel opens when you choose a row. No row is chosen at first, so opening the tab reads no record.
  - There is no retry for dead messages, because there is no retry route yet.
- **No "NEW" pill in the menu.** The cockpit menu has no such pill.
- **Menu at 720 pixels tall.** The cockpit menu now scrolls when the window is too short for it, open or collapsed to icons. Before this change, at 1280 × 720 the last items, Notifications among them, sat under the footer. Collapsed, the label beside a hovered icon is drawn outside the scrolling menu, so it isn't cut off.
