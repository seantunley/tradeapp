/** Support's contact details, help guides and FAQ (#211, #823). Contacts are today's (owner's decision, 3 December 2026):
 *  change them here. Every answer follows the app on main: check the screens before changing the wording. */
import type { IconName } from "../NavIcon";

export const CONTACT = {
  whatsapp: "27848819073", // country code, no "+"
  phone: "+27 84 881 9073",
  email: "dave@fourbuy.co.za",
  hours: "Mon–Fri 08:00–17:00 · Sat 08:00–13:00",
};

export const FAQ_TOPICS = ["Getting started", "Covers", "Reports & values", "Account"] as const;
export type FaqTopic = (typeof FAQ_TOPICS)[number];
type Faq = readonly [topic: FaqTopic, question: string, answer: string];

/** Step-by-step guides, shown above the questions. */
export type Guide = { topic: FaqTopic; title: string; summary: string; icon: IconName; steps: readonly string[] };

export const GUIDES: readonly Guide[] = [
  { topic: "Getting started", title: "Get cover on a vehicle", icon: "getCover", summary: "Submit a vehicle so other dealers can cover it.", steps: [
    "Open Get cover.",
    "Scan or upload the licence disc, or enter the registration and VIN.",
    "Work through the steps in order: Vehicle, Photos, Recon, Service history & plans, then Condition.",
    "With Suggest recon costs switched on, TradeApp looks up market prices for the repairs you mark. This takes about a minute, so carry on. A later step tells you when prices are ready to review.",
    "At Service history, tick the services that are in the service book. TradeApp shows the ones due by the vehicle's mileage. If the vehicle is serviced more or less often, select Change. Select Skip to leave them out. Not sure about the warranty or a plan? Leave it, or select your answer again to clear it.",
    "Check the Province among the vehicle's details. Your dealership's is already picked. Choose another if the vehicle stands somewhere else.",
    "Choose how long the vehicle is open for covers (14 days unless you change it), check the details and submit. On a computer, that is the last step, Review & submit.",
  ] },
  { topic: "Getting started", title: "Inspect a vehicle by voice with Ava", icon: "chat", summary: "Say what you see, and the Recon form is filled in for you.", steps: [
    "Open TradeApp in your phone's web browser and go to the Recon step in Get cover. Ava isn't offered for a vehicle you haven't inspected.",
    "Choose Guided Inspection to be asked about each part of the vehicle, or Inspection Note-Taker to talk freely.",
    "Speak English, Afrikaans or another of South Africa's spoken official languages, or mix them. The form is filled in in English.",
    "Select Start guided inspection or Start note-taking, then Agree and start recording.",
    "Say “I’m done” or tap Finish. Your notes fill in the form.",
    "Check every line before you continue, and correct anything that was misheard. Where a line reads “Check description 1”, describe that item yourself, in English.",
  ] },
  { topic: "Getting started", title: "Change a vehicle you loaded", icon: "edit", summary: "Correct the details of a vehicle still in progress.", steps: [
    "Open My Valuations and select Edit beside Open on the vehicle.",
    "Change the details and select Save changes.",
    "If an answer is missing or wrong, TradeApp names it and opens its step.",
    "Saving loads the vehicle again as a new version with a new TransUnion value. Its active covers are cancelled, and it is open for covers again for its days.",
  ] },
  { topic: "Covers", title: "Compare covers and record the outcome", icon: "submissions", summary: "Choose any cover, or record what happened instead.", steps: [
    "Open the vehicle in My Valuations.",
    "Compare the covers. Each one shows the dealer and dealership. On a computer, select Contact to call or WhatsApp them; on a phone, the Call and WhatsApp buttons are on the cover.",
    "Choose Deal done and pick the buyer: any covering dealer, a dealer outside TradeApp, or Kept for my stock.",
    "If nothing came of it, choose No deal and give the reason. For a vehicle that should not be on TradeApp, choose Loaded by mistake.",
    "Made a mistake? Select Change outcome to open it again.",
  ] },
  { topic: "Covers", title: "Add condition and recon after the deal", icon: "edit", summary: "For a vehicle you loaded without inspecting it.", steps: [
    "Record Deal done on the vehicle. TradeApp asks whether to add its condition and recon.",
    "Select Add details if you have seen the vehicle, or Skip to do it later.",
    "Fill in Recon, Service history & plans and Condition, then select Save details.",
    "Skipped it? Open the vehicle, go to Condition & recon (Recon on a phone) and select Add condition and recon.",
    "You can save these details once. The valuation, the deal and the covers stay as they are. Dealers who can open the vehicle see the details, and those who covered it are told.",
  ] },
  { topic: "Covers", title: "Add an external cover", icon: "user", summary: "Managers: record what a dealer outside TradeApp will pay, before the deal is done.", steps: [
    "Open your vehicle and go to Covers received, then select Add external cover next to the heading.",
    "Choose a saved dealer, or enter the dealership, contact person, work email and mobile.",
    "Enter the amount they agreed to, and choose whether to ask them to confirm it by email.",
    "They open the link, enter a code sent to their mobile, and confirm the vehicle and the amount. The cover sits in the same list, marked External with their answer.",
    "When the deal is done, choose Deal done and pick that dealer as the buyer.",
  ] },
  { topic: "Covers", title: "Record a sale outside TradeApp", icon: "user", summary: "Managers: record the price, the reason and the buyer.", steps: [
    "Open the vehicle and choose Deal done, then A dealer outside TradeApp.",
    "Enter the agreed price in whole rand, including VAT where it applies, and choose why it sold outside TradeApp.",
    "Select the buying dealer from your External dealers, or add them. This is optional, but it builds their purchase history.",
    "Select Review sale, check the details and save.",
    "Details wrong? On the vehicle, select Correct sale, or Change outcome to open it again.",
    "Linked the wrong buyer? Select Remove buyer. Withdraw a request that is still waiting first. If the buyer has replied, use Change outcome and record the sale again.",
  ] },
  { topic: "Covers", title: "Keep your external dealers", icon: "user", summary: "Managers: a private list of the dealers you sell to outside TradeApp.", steps: [
    "On a computer, open Settings in the menu, then External dealers. On a phone, open More, then External dealers.",
    "Select + Add dealer. Enter the dealership, the contact person, their work email and mobile, confirm you may share them, and select Save dealer.",
    "Select a dealer to see what they bought from you. Use Edit to change their details, or to archive or restore them.",
    "Choose Outside sales to see each month's outside sales, their value, the reasons, and how the price compared with the best cover.",
  ] },
  { topic: "Covers", title: "Share a vehicle with another dealer", icon: "share", summary: "Send a read-only link to the vehicle's valuation details.", steps: [
    "Open your vehicle while it is open for covers and select Share.",
    "Choose WhatsApp or Email, or select Copy link.",
    "The link shows the vehicle's valuation details, read only. It works for 24 hours, or until the vehicle closes for covers.",
  ] },
  { topic: "Reports & values", title: "Record My Offer", icon: "key", summary: "Save your purchase offer to the customer.", steps: [
    "Open the vehicle.",
    "Enter My Offer, your purchase offer to the customer, and select Save.",
    "Open Trust Report and switch on Purchase Offer to include it.",
  ] },
  { topic: "Reports & values", title: "Share a Trust Report", icon: "vinReports", summary: "Choose the right version for the customer or your file.", steps: [
    "Open the vehicle and select Trust Report.",
    "Leave these switches off for just the vehicle report. Switch on Purchase Offer to include My Offer. Use Add offer if you have permission.",
    "Choose Dealer File for your own records by switching on Covers Received. It lists other dealers’ names and prices, with or without My Offer. Managers can also switch on External Covers, for covers from dealers outside TradeApp.",
    "Select Generate PDF to preview, then print or download. For a customer copy, Email saves an Outlook draft on a computer or lets you choose your mail app on a phone.",
  ] },
  { topic: "Covers", title: "Give cover on other dealers' vehicles", icon: "giveCover", summary: "Find vehicles open for covers and price them.", steps: [
    "Open Give cover. On a phone, scroll through the vehicles. Above them, pick a body type, search, or use Filters and Sort. On a computer, filter and sort the list.",
    "Open a vehicle to see its details, photos and Trust Report. On a phone, select Details, or Place cover to go straight to the amount.",
    "On a phone, the trade value, retail value and time left stay at the bottom of the vehicle. Select one to see what it means.",
    "Enter your price to place a cover. You can change it while the vehicle is open for covers.",
    "Save a search and choose Push or Email to hear about new matches. WhatsApp is offered too when it can reach you. Select Edit on a saved search to change its name or alerts.",
    "To change which vehicles come first, select My picks on Waiting.",
  ] },
  { topic: "Covers", title: "Follow covers on the Trading desk", icon: "tradingDesk", summary: "On a computer: watch covers move as they happen, if your dealership has it.", steps: [
    "On a computer, open Trading desk from the menu. It isn't on the phone.",
    "Receiving cover has a row for each of your dealership's vehicles: its covers, the highest one, the last change and when it closes for covers.",
    "Under Against trade, each open cover is a dot. Red is more than 5% below the trade value, green is within 5% of it and amber is more than 5% above it. A number above a dot is how many covers share that price.",
    "Giving cover shows other dealers' vehicles, with the trade value and your own cover. You never see another dealer's cover there.",
    "New covers, raises, reductions and declines appear as they happen. Select Show updates when it appears, to put the vehicles in their new order.",
  ] },
  { topic: "Getting started", title: "Send a support ticket", icon: "help", summary: "Ask for help, report a bug or request a feature, and follow the reply.", steps: [
    "Open Support & FAQs and select New ticket, Report a bug or Request a feature.",
    "Describe what happened. Select Attach screenshot if a picture helps.",
    "Select Send ticket.",
    "Open My tickets to read the reply and answer it. Awaiting your reply means support needs something from you.",
    "Still not right after it was resolved? Open the ticket, write what is wrong and select Reopen ticket.",
  ] },
];

export const FAQ: readonly Faq[] = [
  ["Getting started", "How do I submit a vehicle?", "Open Get cover. Scan or upload the licence disc, or enter the registration and VIN. Work through the steps and check the details before you submit."],
  ["Getting started", "How do I resume a saved draft?", "On Get cover, select Resume draft to continue your latest draft. Use Saved drafts to pick another vehicle, or select Delete to remove one."],
  ["Getting started", "Is my work saved while I load a vehicle?", "Yes. TradeApp saves a draft as you work. Select Save draft to put it aside and start another vehicle. On a computer it is at the top of the page, beside Saved drafts."],
  ["Getting started", "I lost signal while sending a vehicle. Was it sent?", "Look for it in My Valuations. If it isn't there, open it from Saved drafts and submit it again. If the first try did get through, the vehicle isn't loaded twice."],
  ["Getting started", "What do the progress bar and the card beside the form show?", "On a computer, the bar shows what each step still needs, such as Photos, 3 of 6. A tick means the step is complete. Select a step to open it. The card fills in as you work: the photo, the details, the marked panels, the recon total and, on Review & submit, the TransUnion values."],
  ["Getting started", "Which province does my vehicle show?", "The one picked on the Vehicle step. Your dealership's is already picked, and you can choose another. Other dealers see it on the vehicle, and the province filter in Give cover uses it."],
  ["Getting started", "Why was my photo rejected?", "“Photo rejected: no vehicle is visible” means the vehicle couldn't be seen in that photo. Take it again with the vehicle clearly in the frame."],
  ["Getting started", "What if I haven't inspected the vehicle?", "On the Vehicle step, tick “I haven’t inspected the car. Covers are subject to inspection.” You skip the recon, service and condition questions, and other dealers see Subject to View on the vehicle. Once its deal is done, you can add those details if you have seen the vehicle."],
  ["Getting started", "Does my phone stay awake while Ava listens?", "TradeApp asks your phone to keep the screen on while Ava listens. Battery saver or an older browser can prevent it, and TradeApp on an iPhone's Home Screen needs iOS 18.4 or later. If the phone locks, listening stops. Unlock it and select Resume inspection. If you don't see that, nothing was noted yet, so start again."],
  ["Getting started", "Which languages can I speak to Ava?", "English, Afrikaans, isiZulu, isiXhosa, isiNdebele, Sepedi, Sesotho, Setswana, siSwati, Tshivenda and Xitsonga. You can mix them in one sentence. The form is filled in in English, with your amounts as you said them. Check every line before you use it."],
  ["Getting started", "Where do I find my vehicles?", "Open My Valuations (Valuations on a phone). It opens on the vehicles still in progress. Use the dropdown at the top to see recent ones with a deal done or no deal. Every finished vehicle is in Valuation History. On a phone, open More, then History."],
  ["Getting started", "Where are the photos, adverts and reports on a vehicle's page?", "On a computer, they are all in view on the page, with the values, the covers, and the condition and recon. Select a recon section, such as Bodywork, to see its repairs. On a phone, scroll down and open Recon, Photos, Market or Reports."],
  ["Getting started", "Can I make the menu smaller?", "Yes, on a computer. Select Collapse menu, the small button beside Help & support, to leave only the icons. Hold the mouse on an icon to see its name, and select Expand menu to open it again. TradeApp remembers your choice on that computer."],
  ["Getting started", "Can I change a vehicle after I load it?", "Yes, on a computer, while it is in progress. Open My Valuations and select Edit beside Open. The phone and the app can't change a vehicle's details. Saving loads it again as a new version: its active covers are cancelled and it is open for covers again for its days."],
  ["Covers", "How do covers work?", "Other dealers give you a price, called a cover, for your vehicle. Open the vehicle to compare the covers and see who gave each one."],
  ["Covers", "Does TradeApp buy my vehicle?", "No. The buyers are other dealers. TradeApp lets you submit your vehicle, compare covers and record the deal outcome."],
  ["Covers", "How long do covers stay open?", "The vehicle is open for covers for 14 days, or the number of days you choose when you load it (1 to 30). The days start when you send it for cover, and start again if you send it again after an edit. After that it gets no new covers, but the covers you received stay open until you record the outcome, or until the vehicle closes by itself."],
  ["Covers", "What if I never record an outcome?", "The vehicle closes by itself 30 days after you loaded it, or when its days open for covers are over if that is later. It is recorded as No deal, its covers close and it moves to Valuation History. To put that right, open the vehicle, select Change outcome and record what happened straight away. You can still choose one of the dealers who gave you a cover."],
  ["Covers", "Do I have to sell to the highest cover?", "No. Choose Deal done and pick any covering dealer. You can also record a sale to a dealer outside TradeApp, or keep the vehicle for your stock."],
  ["Covers", "Can I contact the dealer who covered my car?", "Yes. Each cover on your vehicle shows the dealer's name and dealership. On a computer, select Contact on the cover to call or WhatsApp them; on a phone, the Call and WhatsApp buttons are on the cover. A dealer with no phone number on file shows no contact buttons."],
  ["Covers", "How do I record a sale to a dealer outside TradeApp?", "Choose Deal done, then A dealer outside TradeApp. Enter the agreed price and the reason, and select the buyer from your External dealers if you like. Your dealership's managers record outcomes."],
  ["Covers", "What if the customer sold the vehicle elsewhere?", "Choose No deal, then Customer sold elsewhere. If your dealership bought the vehicle, choose Deal done instead, to record it for your stock or as a sale outside TradeApp."],
  ["Covers", "What if I loaded a vehicle by mistake?", "Open the vehicle, choose No deal, then Loaded by mistake. The vehicle closes and its covers close with it. It stays in your lists as No deal, but it isn't counted in your dealership's figures. Your dealership's managers record outcomes."],
  ["Covers", "Can I add a cover from a dealer outside TradeApp?", "Yes, if you manage the dealership. Open the vehicle, go to Covers received and select Add external cover. It joins the list marked External, with its status, such as Awaiting reply or Confirmed. It can become the highest cover once the dealer confirms it."],
  ["Covers", "Can I bring back a recon supplier I deleted?", "Yes, if you manage the dealership. Open Recon suppliers, select Show deleted, then Restore. Until then their name stays on the repair invoices you recorded."],
  ["Covers", "What are External dealers?", "A private list of the dealers your dealership sells to outside TradeApp, for managers. Only your dealership sees it, and saving a dealer sends them nothing. Find it under Settings on a computer, or More on a phone."],
  ["Covers", "How do I share a vehicle with another dealer?", "Open your vehicle while it is open for covers and select Share. Send the link by WhatsApp or email, or copy it. It shows the valuation details, read only, for 24 hours or until the vehicle closes for covers."],
  ["Covers", "How does Give cover order the vehicles?", "The first time you open Waiting, you can pick the vehicles you like to trade. Favourites come first, then vehicles you like, and passing moves vehicles down the list. Select My picks to change them. For another order, use Sort. For you brings your picks back to the top."],
  ["Covers", "Who can give cover?", "Dealers with Give cover permission can place covers. TradeApp switches it on for each dealer. If you need it, contact TradeApp support."],
  ["Covers", "Where can I see new covers?", "Use Recent activity on Home or, on a computer, the Trading desk if your dealership has it. Open the vehicle to review its covers."],
  ["Covers", "What do the numbers on Home mean?", "At the top are your valuations in progress and, if you give covers, the vehicles available for cover, how many of those were added today (New to cover today) and the vehicles you covered this month. Deals done counts the last 30 days; select the period beside it for This month or an earlier month. Select Worklist to see what needs your attention: vehicles with covers to review, the covers you received today and this month's deals."],
  ["Covers", "What is Today on TradeApp?", "The line on Home that shows the vehicles dealers loaded today, each by its year, make and derivative. On a phone it is called Live on TradeApp. Select its name to see the whole list, then a vehicle to open it."],
  ["Covers", "Where do I see the covers I gave?", "On a computer, select My Covers in the menu. It lists every cover you gave and what became of it. On a phone, open More, then History, then Covers given."],
  ["Covers", "What is a Cover Certificate?", "A private PDF of the cover you gave, with your name, your dealership and the amount. It unlocks on the vehicle once you give a cover, and is available while your cover is active. If you change the amount, download it again."],
  ["Covers", "Why was the amount I typed cleared?", "The vehicle changed while you were typing, and you saw Vehicle updated. Review the vehicle, then enter your amount again."],
  ["Covers", "How do I hear about new vehicles to cover?", "In Give cover, save a search and choose Push or Email. WhatsApp is offered too when it can reach you. When it can't, the search says why. To change a search's name or alerts later, select Edit on it. With nothing chosen, new matches only show in Alerts."],
  ["Covers", "What does Viewed before mean?", "It marks a vehicle in Give cover that you have already opened."],
  ["Reports & values", "Where do I find the Trust Report?", "Open your vehicle and select Trust Report, then choose what to include and select Generate PDF. Covering dealers open it from the vehicle in Give cover."],
  ["Reports & values", "Which Trust Report do I give the customer?", "Use the Customer copy with or without Purchase Offer. The Dealer File lists other dealers' names and cover prices, so keep it for internal use."],
  ["Reports & values", "Can the Trust Report show external covers?", "Yes, if you manage the dealership and the vehicle has external covers. Open Trust Report and switch on External Covers. The report becomes a Dealer File for internal use and lists each dealer, person, date, status and price, without phone numbers or email addresses."],
  ["Reports & values", "How do I choose the reports in a Trust Report?", "Open your vehicle and select Trust Report. Under Reports in this Trust Report, tick the ones you want, or select Run all, then select Order and generate PDF. A report the vehicle already has is used again, not ordered again. You can come back later and add more."],
  ["Reports & values", "Can I leave a report out of the Trust Report?", "Yes. Open Trust Report and switch that report off before you select Generate PDF. The PDF names the reports you left out. The report stays on the vehicle, and you can switch it on again at no charge."],
  ["Reports & values", "What is My Offer?", "Your purchase offer to the customer. Save it on the vehicle. Your dealership also sees it in My Valuations, Valuation History and Deal outcomes. In a report it appears only when you switch on Purchase Offer."],
  ["Reports & values", "Why are trade and retail values labelled as estimates?", "When TransUnion has no value and an estimate is available, TradeApp marks it in amber. The estimate uses the M&M code, year and model."],
  ["Reports & values", "What does Police Assigned VIN mean?", "The vehicle's VIN starts with AAPV. The police give a vehicle a new VIN when its own is missing or was tampered with. Reports on the new VIN may not show history recorded under the original one, so ask the seller for its police papers before you agree a price."],
  ["Reports & values", "What does Check valuation mean?", "TradeApp has declined this valuation. Open the vehicle to check its details, or contact support."],
  ["Reports & values", "Where do I find Reports?", "On a computer, open Settings in the menu, then Reports. On a phone, open More, then Reports."],
  ["Reports & values", "Which adverts do Live listings show?", "Adverts for the same model from your vehicle's own year first. When a site has fewer than 25 of those, adverts from 2 years before to 1 year after are listed below them. The prices at the top still cover only your vehicle's own year. When none of those years has an exact match, other years show. They are asking prices, not sold prices."],
  ["Reports & values", "Can I choose which AutoTrader dealers I see?", "Yes. Open Profile. On a computer, choose Preferences. Under AutoTrader dealer rating, choose All dealers, 3 stars or more, or 4 stars or more. It is saved to your account and applies to every vehicle. It starts at 3 stars or more. All dealers includes sellers without a rating. The Market estimate always uses 3 stars or more."],
  ["Reports & values", "What do the details on a market listing mean?", "AutoTrader adverts show the previous owners, the service history and when the advert was last updated. Select Seller's note to read what the seller wrote. An amber label means the seller's note says the car was stolen and recovered, rebuilt or accident damaged. No label doesn't mean a clean history. WeBuyCars adverts show their own condition grade out of 5, category, service history and condition note. Select Roadworthy issues to read them. Cars.co.za adverts show the seller's condition grade and whether the car has a roadworthy, with a Seller's note and the same amber label. TradeApp hasn't checked any of these."],
  ["Reports & values", "What does \"Your car would fit in about here\" mean?", "It shows where your car's mileage would place it among the adverts for the same derivative and year, from the lowest asking price to the highest. On Give cover it reads \"This car\", for the car you are pricing. It isn't a valuation, a suggested selling price or a suggested cover, and it doesn't look at condition, extras or service history. Select Show on the list to go to that place. With few adverts, or prices that don't follow mileage closely, it says to take it as a rough guide. With fewer than five, it shows no place."],
  ["Account", "How do I change my password?", "Open Profile, then Security, and select Change password. Enter your current password first. Afterwards every session ends, and you sign in again with the new password."],
  ["Account", "I forgot my password. What now?", "Select Forgot password on the sign-in screen and follow the instructions sent to your email address."],
  ["Account", "I still can't sign in. Who can help?", "Select Need help? on the sign-in screen, then Get help signing in. Choose Account access, Password reset or MFA reset and tell support what happens."],
  ["Account", "The security check on sign-in is stuck. What do I do?", "It tries again by itself. If it still doesn't finish, select Retry."],
  ["Account", "How long do I stay signed in?", "On a phone, until you haven't used TradeApp for 12 hours. On a computer or tablet the time is shorter, an hour or less. TradeApp asks whether to stay signed in before it signs you out. Keep a screen lock on your phone, because anyone who can open it can open TradeApp."],
  ["Account", "Can I sign in with Face ID or a fingerprint?", "Yes, with a passkey. In your web browser, open Profile, then Security, and select Add passkey. Next time, select Use Face ID / passkey on the sign-in screen."],
  ["Account", "How do I choose my notifications?", "Open Profile, then Notifications. Every notification has its own switch, including covers accepted, declined or cancelled and an outside buyer's reply. Where a notification also has an Email switch, that one controls the email on its own. Push goes to your signed-in devices; email goes to your account address. A notification you switch off still shows in Alerts."],
  ["Account", "How do I get notifications on my phone?", "Open Profile, then Notifications, and select Turn on beside This device. On an iPhone, first add TradeApp to your Home Screen and open it from there. To stop them on that device only, select Turn off in the same place."],
  ["Account", "Where do I manage my profile?", "On a computer, select your name at the top of the menu. On a phone, open More, then Profile."],
  ["Account", "How do I change my name, mobile number, email or VAT number?", "Contact TradeApp support. Only TradeApp can change your name, mobile number and email, and your dealership's name and VAT number."],
  ["Account", "Where do I see my alerts?", "On a computer, select Alerts in the menu, under Valuation History. On a phone, tap the bell beside Help. Every notification you were sent is kept there for 90 days, even one you switched off for your phone or email. The number shows how many you haven't opened. Open one to go to its car, or select Mark all read."],
  ["Account", "What are credits?", "Prepaid credits for your reports, for dealerships and groups with credit bundles. Credits pay for eligible reports when your balance covers the full cost. Otherwise, the full charge goes on your monthly invoice and you keep your credits. Managers see the balance in Profile, under Billing on a computer."],
  ["Account", "How do I buy credits?", "If you manage the dealership, open Profile and find Credits (under Billing on a computer). Select Request invoice beside a bundle, then Confirm. Your tax invoice appears under Invoices shortly, ready to download. The credits are added once it is paid."],
  ["Account", "How does a colleague get an account?", "They select Request access on the sign-in screen. TradeApp checks the request and sets up the account."],
];

function matches(query: string, text: string) {
  const lower = text.toLowerCase();
  return query.toLowerCase().split(/[^a-z0-9]+/).filter(Boolean).every(word => lower.includes(word));
}

export function matchesFaq(query: string, [topic, question, answer]: Faq) {
  return matches(query, `${topic} ${question} ${answer}`);
}

export function matchesGuide(query: string, { topic, title, summary, steps }: Guide) {
  return matches(query, `${topic} ${title} ${summary} ${steps.join(" ")}`);
}
