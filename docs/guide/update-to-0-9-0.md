# Update to 0.9.0

What is different after the update from 0.7.1 or an older version: in your emails, documents and figures, and in the API. What is new is in the [release notes](https://github.com/pigontech/inkvoice/releases/tag/v0.9.0). 0.9.0 follows 0.7.1 directly, there is no 0.8.0.

## Before you update

1. **Make a backup.** Download the database under **Settings → Data**, or stop the app and [copy the whole data folder](/guide/deployment#copying-the-files-by-hand). The first start of the new version changes the database (migrations 47 to 77), and an older version can't read it after that.
2. **Look at your image tag.** `latest` is the newest release from now on. A tag such as `0.7` or `0.7.1` stays where it is, so change it to `0.9`. See [Which image tag](/guide/deployment#which-image-tag).
3. **Check Region** under **Settings**, and the language of your customers. New documents and emails go out in it, also those that recurring invoices send by themselves. See [The language of new documents](#the-language-of-new-documents).
4. **Behind Nginx**, **with the `docker-compose.yml` of the repo** or **without Docker**, read the next three sections first.
5. **If your customers pay with Stripe**, read [Stripe payments](#stripe-payments) before you update. There is something to turn off first, and something to do in your Stripe account once.
6. **Update the mobile app** to version 1.3.0 before you turn on two-factor sign-in.

Then update as described under [Updating](/guide/deployment#updating).

## Nginx and other proxies

* Nginx refuses uploads over 1 MB unless you raise `client_max_body_size`. Files and receipts need 11 MB, a backup of Crater, InvoiceShelf or Invoice Ninja 100 MB, and restoring a database up to 500 MB. `client_max_body_size 510m;` covers all of them. Caddy and Traefik have no limit unless you set one.
* Files on invoices are stored in the database, so it and its backups grow with them.
* **On Railway, five wrong passwords of one visitor kept everybody out for 15 minutes,** because Railway puts a server of its own last in `X-Forwarded-For`. Set `TRUST_PROXY=x-real-ip` there, and every visitor counts on their own. The default stays as it is.

## Docker Compose

* **The `docker-compose.yml` of the repo now passes on every setting in `.env`.** It left out the keys for Stripe and PayPal, single sign-on, `SESSION_TTL`, `ENABLE_HSTS`, `UPDATE_CHECK`, `ALLOWED_ORIGINS`, `DEVICE_SESSION_IDLE_DAYS` and the login limits, so they did nothing there. Look through your `.env` before you take the new file: what it says counts from then on. A compose file of your own, such as the one from Getting Started, stays as it is.
* **The app starts with a copy of `.env.example`.** Docker Compose took the comment behind an empty value for the value, so the app stopped with "PDF_RENDERER_URL must be a valid URL". The comments now stand on lines of their own, and a value that is only a comment counts as not set, in an older `.env` too.

## Without Docker

* **To update,** stop the app, run `git pull`, `bun install` and `bun run build` in the Inkvoice folder, and start it again with `bun run start`. You need Bun 1.4.4 or newer: `bun --version` shows yours, and `bun upgrade` brings the newest.
* The app now reads the `.env` in the main folder, which it ignored before. Check what is in it before you start the new version. A `DATABASE_PATH` there that points somewhere else makes the app open another, maybe empty, database.
* `bun run db:reset` now resets the database the app uses. It asks first.
* A copy of `invoice.db` alone can miss the newest changes while the app runs. If your backup does that, switch to the new command.

## Stripe payments

* **Payments on Stripe's page now reach their invoice.** Until now Inkvoice refused the messages Stripe sends about them, in every version. The customer had paid and the money was in your Stripe account, but the invoice stayed open, and could get reminders and late fees.
* **First turn off reminders and late fees** under **Settings → Reminders**, best before you update, until you have done the next three steps. Otherwise they go on for invoices that are already paid.
* **Look into your Stripe account once after the update.** Stripe sends a message again for up to three days and can turn an endpoint off that keeps failing. Under **Webhooks**, open the endpoint of your Inkvoice, turn it on if it is off, and send the failed deliveries again (**Resend**, for 15 days). See [Stripe's guide](https://docs.stripe.com/webhooks#automatic-retries).
* **Compare the payments in Stripe with your invoices.** Stripe sends nothing while an endpoint is off, so those payments are not among the failed messages. A command lists what was paid on Stripe and has no payment here: `docker exec --user bun inkvoice bun run packages/backend/src/scripts/stripe-missed.ts`, or `bun run stripe:missed` without Docker. It changes nothing. With `--record` at the end it adds the payments to their invoices, with the day the customer paid, and sends no emails. The [docs](/features/payments#payments-that-are-missing) say what it leaves alone.
* **Look at each "Online payment could not be recorded"** under **Activity**. The customer may have paid twice, for example by bank transfer after a reminder, or paid an invoice that you voided since.
* **Look at reminders and late fees** that went out in the meantime for invoices that were paid, and tell these customers. Take such a fee off with a credit note, or the invoice stays open with it. If a customer paid the fee, or paid twice, pay the money back, or use it for the next invoice if they agree.
* **Invoices you marked as paid by hand stay as they are.** The same payment is not added a second time when Stripe's message comes in later.
* **Messages you send again can email your customers:** with payment confirmations on, they get one for each payment that comes in this way.
* **Past months can change.** Revenue goes up in the months of these invoices. If you filed a tax return with the old figures, compare them, and ask your accountant or tax office about any difference.
* **Saving a card or bank account at checkout works now, and with it automatic charging (Auto-bill).** Until now the box was there, but nothing was saved. Sending Stripe's message again saves it. Customers whose message is too old for that have to pay once more with the box ticked.
* **A payment is also recorded when your customer comes back from Stripe's page**, whether or not Stripe's message has arrived. Keep the webhook: only it tells Inkvoice about a customer who closed the window before, and how a bank debit ended.
* **Bank debits (SEPA) reach their invoice too.** They take about five business days. Until then the invoice shows "Payment processing", and Stripe's message then closes it or says that the debit failed. The command also finds the ones that went through before the update.
* **A payment has the day the customer paid**, not the day the message arrives.
* **Customers who paid with Stripe see a thank-you page.** Without an account in your Inkvoice they landed on the sign-in page.

## Emails that start by themselves

* **A customer accepts or rejects a quote:** you get an email at your company address. Turn it off under **Settings → Email → Notifications**.
* **A customer accepts a quote on its page:** they now get an email that confirms the quote, the options they chose and the total. It goes to the addresses you sent the quote to, or to the customer's main address. When none could go out, the bell and the email you get say so.
* **A customer writes a message in the portal:** you get an email at your company address, with a switch of its own at the same place.
* **Recurring invoices with Auto-send and automatic charging (Auto-bill) both on:** when the charge succeeds at once, the customer now gets one email, the payment confirmation with the invoice in it. Until now they got none. It goes out even when payment confirmations are off.
* **Built-in emails change their language** if a customer, an invoice or your **Region** setting is not English. For one language for everybody, write your own text under **Settings → Email → Email templates**. English emails stay as they were.
* **The addresses in BCC email** also get a copy of statements, payment confirmations, quote reminders and the confirmation of an accepted quote.
* Automatic statements, payment confirmations and quote reminders stay off until you turn them on.

## The language of new documents

* **New documents print in the customer's language**, else in the one of your **Region** setting. Until now the four templates besides DIN 5008 were always English. Check **Region** and the language of your customers before the next ones go out, above all before recurring invoices do. To keep English for a customer, choose English as their language. A single invoice can have its own.
* **Invoices you already issued keep their words**, and a sent quote does until you edit it. Drafts from before the update print in the new way. From now on a document keeps the language it went out in, also when you change the customer's later, and so do its e-invoice and a late fee that is added to it.
* **DIN 5008 follows the customer's language when the customer has one, and stays German otherwise.** Copies you make of it do the same.
* **Town and postcode are in the order of the customer's country**, and the country has its name instead of its code, on documents you send from now on. What is already out stays as it is. Your own templates can use <code v-pre>{{#customer.place_lines}}</code>, and <code v-pre>{{formatted_quantity}}</code> for quantities with the decimal mark of the amounts.
* **A draft's number on the PDF and in the app is in your language**, such as ENTWURF-82937e.
* **The words follow what is on the document.** A tax number is called VAT ID when it starts with a country code such as DE or FR, and tax ID otherwise. A document without tax just says "Total", without "incl. tax".
* **If your business is in Germany and has no VAT ID**, new documents print your tax number (Steuernummer) with every built-in template. Until now only DIN 5008 did, and German invoices need one of the two. Check that it is filled in under **Settings → Business**. If your customer already has an invoice without it, ask your accountant or tax office what to do.
* **If your business is in Türkiye**, your new Turkish invoices and credit notes say that they do not replace an e-Fatura, e-Arşiv Fatura or e-Serbest Meslek Makbuzu.
* A few English words are now the same in all templates: "Amount due" was "Balance Due" in some, and a tax without a name is "VAT (20%)" instead of "Tax 20% (20%)".
* Templates you made or edited yourself print as before.

## Tax and amounts on new documents

* **Tax is now rounded once per tax rate**, on the net total after the discount, instead of on every line. Totals of new invoices and quotes can differ by a few cents from before, up or down, also on recurring invoices. With prices including tax, the tax is what the total contains.
* **Invoices you have already issued keep their amounts**, and a credit note follows its invoice. A draft from before the update can change by a few cents when you save it again.
* The setting "Rounding mode" is gone: it was saved but never had an effect.
* **A unit price with more than two decimals now shows them** on drafts and on what you send from now on, for example from the API: 1,000 at 0.025, where it said 0.03. Invoices and quotes that are already out keep the cents they went out with. Amounts and totals stay the same.

## New invoices and schedules

* **Recurring invoices keep more of their template:** prices including tax, language and tags. The next invoice of a schedule can differ from the last one, so look at your templates. A late fee on the template invoice is no longer copied, see [Late fees](#late-fees). Files you add to a template go out with every new invoice.
* **Invoices and expenses in another currency start with a rate** instead of 1: the European Central Bank's when **Auto-fetch rates** is on, else the last one you used. Existing ones keep theirs.
* An invoice made from a quote gets your default payment terms and a due date. A duplicate is issued today, with the same time to pay.
* New invoices and quotes of users who are not an owner or Admin start with your defaults: due date, payment terms, notes and currency. They were saved without them, and in USD (#85). If an invoice your customer already has is in the wrong currency or without your sentence about taxes, ask your accountant or tax office what to do.
* An invoice imported or created over the API without a currency takes the customer's or yours, not USD.
* **A monthly invoice that starts on the 31st goes back to the 31st after a shorter month.** Until now it stayed on the 28th after February. A schedule that has already moved to the 28th stays there: change its next date once to bring it back.

## What is open

* **Printed invoices show credit notes.** The built-in templates list them below the total, also a small difference you wrote off, and end with what is still open. A template you edited keeps its lines, the [docs](/TEMPLATE_VARIABLES#payments-and-what-is-still-open) list the new variables.
* **Credit notes now lower what is open** on their invoice everywhere: on the invoice and its link, in the customer portal, in online payments, reminders, late fees, the dashboard, the aging report and the forecast. Outstanding and overdue amounts go down if you have credit notes on unpaid invoices. A percentage late fee is worked out on the total less credit notes. The page behind the invoice's link says how much was taken off and links the credit notes you published, also those from before the update.
* **An invoice settled by payments and credit notes together becomes Paid.** An older one changes its status with the next payment or credit note on it, but shows nothing open at once.
* **A customer's credit** is only what they really paid too much. A credit note on an unpaid invoice no longer counts as credit, and an overpayment does.
* **Credit used on another invoice** no longer counts as new money: it is in no revenue and in no accounting file.
* **Written off** is new, for a bad debt. The customer never sees it.
* An overdue invoice stays **Overdue** after a partial payment.
* A completed invoice opens again when you delete a payment, or void or delete its credit note, and something is open after it.
* The GiroCode on an invoice asks for what is still open, with credit notes taken off. The built-in templates end with the same amount. A template you edited can still print another one.
* **A voided invoice has no payment QR code any more.** With the code turned on in **Settings**, a voided invoice still asked for its amount.

## Statements

* A statement of account names the own currency and amount of a document that is not in your reporting currency. The figures stay the same.
* A statement shows early-payment discounts, refunds and small differences on lines of their own, and its aging adds up to the closing balance. The balance of a customer who took a discount or got money back can differ from an earlier statement.
* **Credit notes you marked as paid before the update** count as money paid back, on the day you marked them, with what the customer had too much at that time. Look through them if you use credit notes: one that names the wrong amount can be corrected with **Undo refund** and **Mark as refunded**.

## Reports and accounting files

If you filed a tax return with a figure that changes here, compare it, and ask your accountant or tax office about any difference.

* **Tax summary:** the taxable amount and the tax are now the same as on your invoices, also with a discount on the whole invoice. Versions 0.3.4 (7 November 2026) to 0.7.1 left that discount out and could show more tax than your invoices, or less in a period with a credit note. Only the report changes, not your invoices. If you filed a tax return with the old figures, compare it with the new report, and ask your accountant or tax office about any difference.
* **Tax summary, early payment discounts:** a discount that a customer took now lowers the tax on the day of the payment, for businesses in Germany, Austria and Switzerland. In most other countries it stands below the total for information. The figures of earlier periods can change too. If you filed a return with the old ones, compare them and ask your accountant or tax office about any difference.
* **Total revenue** takes a credit note off once it helped to settle its invoice, also on old invoices.
* **Revenue no longer counts the early-payment discount.** The dashboard, profit and loss and revenue by product leave it out, so past months can be lower by the discounts your customers took.
* **Revenue by customer and by product** count an invoice from the first payment, also while it is partly paid or overdue. By product takes discounts and credit notes off.
* **Revenue by product** takes credited quantities off. Until now it added them, so it showed too many sold and too low an average price.
* The cash-flow forecast shows overdue money on its own line, no longer mixed into the first month (#82).
* **The forecast counts a recurring invoice in the month it is due**, not in the month it is made. With 30 days to pay, the invoice of 20 January is money for February. One that charges a saved card counts on the day it charges. Open invoices without a due date were left out, now they have a line of their own (#97).
* **You can change your reporting currency later.** Inkvoice asks for the rate between the old and the new one and converts the exchange rates of all invoices and expenses with it. The invoices themselves do not change. If you changed it before this update, the old rates stayed, and reports, the tax summary and DATEV files can still be off. The [docs](/features/reports#if-you-changed-it-in-version-0-7-1-or-older) say how to put that right.
* **A customer's invoice count leaves credit notes out** and shows them beside it. A schedule's list of invoices shows what a copy comes to, without late fees.
* **DATEV:** the payments file now books an early payment discount next to the payment that took it, one booking per tax rate. Before, the rest of such an invoice stayed open. If your advisor closed it by hand, do not import the payments of that period again.
* The DATEV export says in your language what is missing or wrong in its numbers.
* **Credit notes are in the Xero and QuickBooks files.** For Xero they are in the invoices file with negative amounts, for QuickBooks in a file of their own with positive ones. Until now they were in neither, so your accountant had too much revenue and VAT. If you entered credit notes in your accounting by hand, leave them out of the import, or they count twice. If they are missing there, tell your accountant.
* **Xero and QuickBooks files** have the discount in the lines. Before, the lines added up to more than the invoice, and so could their tax. Money paid back is in the payment files as a negative amount, and in the DATEV file as a booking the other way round. If your accountant already has a period, do not import it a second time, but tell them if it has discounted invoices, credit used on another invoice or money paid back.
* **The Back button between two reports shows the report you came from.** Until now it could end on "Something went wrong". And when you change the report or its dates quickly, a late answer no longer puts the figures of the one before in its place.
* **In the QuickBooks file, quantity times rate makes the amount** of an invoice line, as in the Xero file: the rate has four decimals where two are not enough.
* The dashboard says when an invoice in a foreign currency has no exchange rate and counts 1:1, with a link to the report that sets it. The invoice list shows what is still open on a partly paid invoice.

## Early payment discount

* **An early payment discount is now on the invoice.** Every new invoice with one says it in a line under the total, for example "2% discount if you pay by 10 January 2027: 980.00 instead of 1,000.00", and so do the e-invoice, the invoice link and its emails. Versions 0.2.0 to 0.7.1 saved the offer but did not show it to your customer, although our docs said that the PDF does. Invoices you have already sent stay as they are: if an offer should still count, write to your customer. If you agreed on a discount with a customer and the invoice does not say so, ask your accountant or tax office what to do. If you wrote the discount into the notes or payment terms yourself, take it out of your drafts, or they have it twice. A template you edited does not have the line until you [add it](/TEMPLATE_VARIABLES#cash-discount-early-payment-skonto). Businesses in Belgium do not offer it: VAT is due there on the reduced price, also when nobody takes the discount, and Inkvoice cannot calculate that yet.
* **Your customers now see an early payment discount and can use it**. Stripe and PayPal take the reduced amount until the last day. New invoices of a schedule take over the discount of their template invoice too, for schedules you create or save from now on. Older ones go on without it until you save them, and invoices that are charged automatically do not offer it.
* Deleting a payment takes back the early-payment discount only if that payment took it. On a customer statement the discount has the day of that payment.

## Late fees

* **A late fee stays on the overdue invoice it was added to.** New invoices of a schedule, duplicates and quotes made from that invoice no longer have it. Until now each of them had the fee again, even without a late payment. The update does not take it out of invoices, drafts and quotes you already have. If you use or used late fees, look for the line "Late payment fee" there, above all in the invoices of a schedule. If your customer already has an invoice with a copied fee, ask your accountant or tax office what to do. A copied fee is an ordinary line for the app: a schedule whose template invoice has the fee only as a copy still bills it, so choose another template invoice there. The cash-flow forecast counts what the schedule will bill (#95).
* **Late fees no longer wait until somebody opens the invoice list.** The server adds them within the hour in which they fall due, and the reminders name the higher amount from then on. That goes for fees that fall due after the update; older ones are added when you open the list, as before.
* **No late fee before the last day to pay is over where your business is**, and none while a bank debit is on its way. In America the fee came some hours early. If a customer who paid on the last day has such a fee, take it off with a credit note, and pay it back if they paid it.

## Credit notes

* **A credit note now says so.** The built-in templates and the email call it by its name in your customer's language, such as "Credit note" or "Rechnungskorrektur", and the online page does so in the reader's. All of them name the number and date of its invoice. They ask for no money: no bank details, payment QR code, due date or payment terms. Until now a credit note had the title of an invoice, and most templates printed your bank details on it.
* **Your own templates can say it too** with the [new variables](/features/templates#credit-notes-and-quotes), and you can now email a credit note from its page.
* Numbers and amounts stay the same. An older credit note or quote shows the new title when you open, download or send it again, so it can look different from the copy your customer has. It keeps its language: English, or German with DIN 5008.
* Templates you made or edited yourself do not change. Open a credit note and a quote with them and check the title.
* The email for a credit note uses the built-in text, also when you saved your own text for invoices.
* **The credit notes of an invoice can't come to more than its total.** Drafts count too, voided and deleted ones don't. The dialog says how much can still be credited. An invoice that was credited too much before the update stays as it is, but a credit note you have not sent yet only goes out if it still fits, and no more than the total can be marked as refunded. Void or delete the credit note that is too many: as long as it is there, what was credited too much counts as credit of the customer. If your customer already has it, ask your accountant or tax office first.
* A credit note keeps the tax rate of its invoice when you changed the tax in the meantime.
* **The credit note of an invoice with a negative line has the right amount.** It credited such a line once more instead of taking it back, so for an invoice of 110 (120 less a line of 10) it said 130. Credit notes you already have stay as they are. If one says too much, void or delete it and create it again. If your customer already has it, ask your accountant or tax office first.
* A credit note for a whole invoice takes back its exact total, also where rounding made it a cent more or less than its lines (#94).
* A credit note has no **Edit** and no **Duplicate** any more: they turned it into something that did not fit its invoice.
* The page of an invoice names every credit note on it, not only the first, and a published quote says **Published** instead of Draft.

## Quotes

* **Quotes in the Editorial and Swiss templates** now say "Quote" and "Valid until". Until now these two said "Invoice" and "Due". If a customer booked or paid such a quote as an invoice, ask your accountant or tax office what to do.
* **A quote you sent before the update keeps its amounts too**, but the invoice you make from it, or its instalments together, can be a few cents away from it. If your customer accepted a fixed total, compare the draft with it before you send the invoice.
* **A quote you bill in instalments after the update** can give other amounts per invoice than before. The quote itself keeps its amounts, and so do the invoices you already made from one, drafts too, until you save them again. If an older last invoice has a line "Rounding adjustment", the tax of these invoices together can differ from the tax of the quote, because that line has none. Compare them, and ask your accountant or tax office about any difference.
* **Before a customer accepts a quote,** its page shows once more what they take and the total with tax, and the last button says that accepting means an obligation to pay. EU and UK law asks for such wording when the customer is a consumer.
* **Bill a new quote in instalments, and the invoices add up to it to the cent:** the lines, the discount, the tax at each rate and the total. Half of 1,000 flyers at 0.05, which is 60.00 with 20% tax, is now 30.00 twice. It was 36.00 and 24.00, with 12.00 tax instead of 10.00. The last invoice takes the cents that rounding leaves, and the line "Rounding adjustment" is gone (#94).
* **Quotes expire on their own** once their last day has ended everywhere in the world (12 hours after midnight UTC), and their link takes no answer after that.

## Merged invoices

* **Merging drafts (Consolidate) bills nothing twice.** The drafts go to the trash, and their time, expenses and quotes count as billed on the merged invoice. It keeps the notes, tags and files of the drafts, and what they agree on, such as the time to pay and the template. A late fee on it is printed after the lines of the drafts, which keep their headings. To take a merge back, delete the merged invoice and restore the drafts.
* **Drafts you merge go to the trash.** Until now they stayed open, so delete the old ones you no longer need.
* **Merged drafts are taxed as one invoice**, so the total can be a few cents away from the sum of the drafts.
* **A merged invoice prints its own lines.** Until now its PDF and link showed the lines of the drafts. If line items changed after merging, or you deleted a draft, the PDF can now differ from the one your customer has. Compare the two before you email it again, and ask your accountant or tax office about any difference.
* The note "Consolidated from DRAFT-..." is no longer added. Invoices you merged before keep it, so take it out of drafts you have not sent.
* Tracked time that became open again because you deleted a merged draft counts as billed again, as long as the merged invoice is there.

## Customer portal

* **You and your customers write to each other about an invoice.** Customers could already write in the portal, but the app showed you only the start of a message, in the bell. Now the invoice's page has **Messages**, where you read what they wrote, also before this update, and answer. They get your answer by email with a link to the portal, and you get an email when they write. The bell names who wrote and opens the invoice at the message. The [docs](/features/customers#client-portal) describe both sides.
* **What is open in total** stands at the top, for each currency, with the overdue part apart.
* **Quotes are in the portal too**, with their status and how long they are valid. A click opens the quote, where the customer picks options and accepts or declines it. Drafts never show.
* **Every invoice you sent opens in the portal,** also one you never shared with a link. You see that it was viewed, nothing else changes, and the way in ends with the portal. An invoice whose sharing you stopped stays closed.
* **The download of a year has PDFs** when your server has a PDF renderer, and the ZUGFeRD PDF you sent where there is one. It had pages to print. With more than 200 documents in a year it comes by the quarter.
* **The portal fits a phone**, names your business, opens an invoice, says which one is a credit note, and shows how many messages each has.
* The customer portal no longer says that the link has expired when the server cannot be reached. The same goes for the links to invoices and quotes, and for the app itself, when a proxy such as Traefik answers with a 404 while Inkvoice restarts.
* The customer portal says so when a message could not be sent.

## Numbers typed with a decimal comma

* **Quantities, prices, rates and amounts can be typed with a decimal comma.** Version 0.7.1 and older dropped the comma without a word: 6,5 became 65, and a price of 1.234,56 became 1.23. The update does not change numbers that were saved that way. If you type numbers with a comma, look for saved numbers that are not what you typed. Start with the numbers the app keeps using: products, tax rates, hourly rates, the late fee in **Settings** and the template invoices of schedules. Then look at quotes, invoices, payments and expenses. If such a number is already in an invoice your customer has, or in a tax return, ask your accountant or tax office what to do. 1,234 is read by the number format in **Settings**, as 1.234 or 1234, and a single point is always the decimal point: 1.500 is 1.5. The total now counts along while you type.

## Cash in Germany

* **Companies in Germany can't choose Cash** for payments and refunds, because software that records cash sales there needs a certified security device (TSE). Enter cash in your till or cash book. What you recorded before stays as it is.

## E-invoices

* With a PDF renderer set up, the ZUGFeRD PDF looks like your invoice template. Without one it keeps the built-in layout (#90). Its page shows the invoice as it was issued, like the XML inside: payments that came later are not on it.
* **Without a PDF renderer, the PDF of a ZUGFeRD or Factur-X e-invoice is in the language of the document as well.** It was always German before.
* **The PEPPOL schemes of each country.** **Settings → PEPPOL** and the customer form offer them from one list, those of the own country first. **If you picked your scheme under Settings → PEPPOL, check it there:** up to version 0.7.1 the page suggested one that is not the usual one in Austria, Denmark, Finland, Italy, Switzerland and the United Kingdom. A line under the field names the usual one when yours belongs to another country.
* **A customer's receiver ID goes out with the code of the scheme you chose**, `9930` also where `DE:VAT` is saved. Until now an XRechnung or ZUGFeRD had the scheme as it was saved, or `0088` (GLN) without one, and a PEPPOL BIS file had no receiver ID. Now a PEPPOL BIS file has it too, and without a scheme only a GLN is recognised. For any other number the check before sending asks for the scheme: an XRechnung or ZUGFeRD then has the customer's email address instead, and PEPPOL needs it filled in. E-invoices you already created stay as they are.
* **An XRechnung, ZUGFeRD or PEPPOL file whose VAT at one rate is 1.00 or more away from the rate times the net total is no longer created**, because e-invoice checks reject it. Only older or imported invoices with about 160 lines or more, and credit notes for them, can get there, and the app tells you what to do.
* **A `#` in the notes or payment terms no longer makes an XRechnung or PEPPOL file invalid.** E-invoice checks read "Order #1, #2" as a code and refused the file. Now such a text arrives as text. An early-payment discount written the XRechnung way (`#SKONTO#TAGE=14#PROZENT=2.00#`, on a line of its own) still arrives as one.
* **XRechnung and ZUGFeRD files carry VAT IDs in the form validators accept,** without spaces and in capitals, however you typed them, and leave out a customer's number without a country in front, such as a US EIN. Files with such a number, or with small letters at the start of a VAT ID, were refused.
* **The FatturaPA file has the VAT number without the country code,** which has a field of its own.
* **A FatturaPA (over the API) has only the characters and lengths that Italy's SdI takes.** One euro sign or long dash was enough to refuse the file. Now `50 €` is sent as `50 EUR` and `Łódź` as `Lódz`, and a text that is too long ends at a word. An invoice number of more than 20 characters answers `422`.
* **PEPPOL BIS files follow the BIS Billing 3.0 rules.** A customer or a business with the e-invoice format PEPPOL BIS got a file that networks could refuse, for example with several notes, a negative credit note or an email address as the PEPPOL ID. The file is new. The check knows what Denmark, Germany, Iceland, Italy, the Netherlands, Norway and Sweden ask of their sellers, and the check digits of company numbers from Belgium, Norway and Sweden. CI checks sample files with the KoSIT validator and the PEPPOL BIS rules of version 3.0.21. Inkvoice can't make a valid PEPPOL file for a business in Greece.
* **What an e-invoice is missing shows before you create it**, on the invoice and in the send dialog, with a link to the settings or to the customer. **Sending over PEPPOL stops at more errors than before**, such as a mistyped company number: they were refused later until now.
* **Settings → PEPPOL appears as soon as e-invoicing is on.** The switch for PEPPOL was on a page that only showed when PEPPOL was on already.
* **Your PEPPOL ID is your electronic address in XRechnung and ZUGFeRD files too**, while PEPPOL is on under **Settings → PEPPOL**. Until now they had your email address. E-invoices you already created stay as they are.
* A changed PEPPOL sender identity counts for every document you send after it, also for one that is waiting.
* **If your business is in France:** Settings → E-invoicing has a card for what your invoices have to say: services or goods, the 40 € for recovery costs, the penalties for paying late and the discount for paying early. The texts are proposed in French, you change and save them, and they stand on every invoice you issue from then on and in its Factur-X file. When you create an e-invoice, Inkvoice warns about things that French platforms refuse. If you have these sentences in your notes or payment terms, take them out there. A template you edited needs a [line for them](/TEMPLATE_VARIABLES#notes-of-an-invoice-from-france).
* **The sentence of a small business in e-invoices is new.** For a German Kleinunternehmer it is "Umsatzsteuerfrei nach § 19 UStG (Steuerbefreiung für Kleinunternehmer)", because the sale is exempt since 2025 and the invoice has to name the exemption. For the French franchise en base it is "TVA non applicable, article 293 B du CGI", word for word as the law has it. A sentence in your own notes stays as it is, so check it there. The German one no longer appears twice, and no longer on an invoice with reverse charge only. Invoices from before this update keep the old words.
* **An XRechnung for a customer without a Leitweg-ID shows a warning:** the field for the buyer's reference then has your invoice number. Between businesses that is enough, a public buyer in Germany needs its Leitweg-ID there.
* **The e-invoice inbox reads more files:** corrections with a minus, credit notes in the UBL format, and files that other programs write in their own way. Until now the number, the supplier's VAT ID or the total could be missing or wrong in them, such as the amount of one line in place of the invoice's. An XML that the inbox cannot read as an invoice gets a note. What is in the inbox already stays as it was read, so check such entries against their file, which the inbox keeps as it came.
* A French invoice whose notes name article L. 233-3 du CIBS doesn't get the sentence about article 293 B du CGI on top.
* **A unit price in an e-invoice has the decimals it needs:** as many as it takes for quantity times unit price to make the line's amount to the cent, up to ten, or six for a seller in France. Until now the XML rounded it to four decimals or fewer. This matters for small prices in large quantities and for prices including tax. No line amount, tax or total in the XML changes with it.

## Time tracking

* **Hours on an invoice are locked.** Only their description can still be changed. Until now they could be edited or deleted, and the invoice stayed as it was. They are free again once the invoice is voided or deleted. If your customer already has it, ask your accountant or tax office first.
* **Time you add without a start time has only its day.** Until now it started at 9:00.
* Time tracking shows rates and open hours in the currency the customer is billed in. It wrote the amount with your own currency, although the invoice came out right.

## The language of the app

* Invitations and password resets for your team are in the language of your **Region** setting.
* Whoever never picked a language sees the app, the sign-in page and the pages behind your customers' links in the language of their browser after the update, or in English if Inkvoice does not have it. Until now that was always English.
* A language picked before stays in that browser. A new choice is saved to the account, no longer only in the browser.
* The French dialog that voids an invoice had two buttons that read the same.
* The activity log and the bell are in the language of the interface. Voiding an invoice is only in the log, no longer in the bell. A credit note is called "Alacak dekontu" everywhere in Turkish, and the Spanish texts say usted throughout.
* The page with incoming e-invoices and the last messages that were always English are translated, also on the sign-in page and on the pages behind your customers' links.
* The first setup starts from the country of your time zone. A browser in US English no longer means the United States.

## The mobile app and two-factor sign-in

* The mobile app needs version 1.3.0 or newer to sign in to an account with two-factor on. Update it before you turn two-factor on. Turning it on signs out your other browsers and phones.
* The invoice form of app version 1.2.0 still rounds the tax on every line, so its total can be a few cents off until you save the invoice. Version 1.3.0 counts like the server.
* The app shows a heading, a text or a subtotal as a line with the quantity 0 for now. Saving the invoice in the app keeps them.
* The app shows an optional line of a quote like any other. Saving the quote there keeps it optional, as long as its description stays the same. Accept a quote with options in the browser: the app can't ask which ones the customer takes, so the server refuses it there.
* The keys are encrypted with `JWT_SECRET`. If you change it, only recovery codes work.

## Documents and emails

* **On a computer, the page behind an invoice or quote link shows the whole document.** Until now the total could be below the edge of the frame.
* **Notes keep their line breaks on paper.** The built-in templates ran them together, on invoices, credit notes and quotes.
* **An invoice made from a quote without notes gets your default notes,** so a sentence about your taxes in them is no longer missing. If it is missing on an invoice your customer already has, ask your accountant or tax office what to do.
* A customer name with special characters such as `$&` stays as it is in reminders.
* A short invoice your customer prints from its link fits on one page, as it does for you.
* Emails carry your company's name as the sender when **From name** is empty. Until now they showed the bare address.
* The test email is in your language.
* The email with an invoice that is already paid says so and leaves out the due date. A text you saved under **Settings > Email** stays as it is.
* A payment confirmation says that the payment itself is in the sum received so far.
* The pages behind your customers' links write amounts as the document does. A German customer read 1.250,00 € on the invoice and €1,250.00 below it.
* **The Swiss and the Editorial template print cleanly:** the numbers of neighbouring columns no longer touch, and a short invoice fits on one page.
* **Totals of a million and more no longer touch their label** in the Swiss, Editorial and Minimal templates. In Swiss and Minimal, a long total ran past the end of its line.
* **On DIN 5008, the sender's line above the address can be read** when the address has seven lines or more. Until now it was cut in half or gone.

## Forms and lists

* **The last change to an invoice or quote is no longer lost when you leave the page at once.** Drafts save themselves a second and a half after a change. Leaving before that, by the menu or with Back, now saves first. When a draft can't be saved, because it has no customer yet for example, the app asks before you lose it, and closing or reloading the tab asks too.
* **A new invoice or quote you start from an open draft no longer overwrites that draft.** It happened with **New invoice** or **New quote** in the search (Ctrl+K or ⌘K) while the draft was open for editing.
* **When your session ends while you fill in a form, you sign in over it and go on:** what you typed is still there. It was gone before. **Logout** asks before it drops unsaved changes.
* **Digits typed right after Tab stay in a number field.** On a slow computer, or in a long invoice, the first one could get lost: 1234 became 234.
* A short gap in the connection no longer leaves a page half empty: it asks again. A page that cannot be loaded says so and offers **Retry**, instead of loading forever.
* **Copy link and the other copy buttons work on a server without HTTPS,** such as one in your home or office network. Until now nothing was copied there. When the browser refuses to copy, the app says so.
* **When the server can't be reached, the app says so in your language.** Until now a button showed the browser's own English words, such as "Failed to fetch".
* The first setup no longer opens in a workspace that is set up, when its settings could not be loaded.
* **Add customer** in the search starts with an empty form while another customer is open, and going from one customer, product, expense or invoice to the next never shows the first one under the address of the second.
* **The search finds a name however you type it:** "celik" finds "Çelik", "istanbul" finds "İstanbul" and "strasse" finds "Straße", in the lists, in the search at the top and where you pick a customer or a product. Filtering by a tag that starts with a letter such as Ö or É works too.
* **Type the name of a page in the search at the top (Ctrl+K or ⌘K), such as "settings", and Enter opens it.** Until now Enter opened the form for a new invoice, whatever you had typed. When nothing has that name, the search says so.
* When you delete the last row on the last page of a list, the list goes to the page before it. Until now it said that there was nothing yet.
* **Generate now** on a schedule makes one invoice when it is clicked twice.
* An invoice or quote in the trash can be opened, but no longer changed or emailed.
* The preview of an invoice or a quote also has the change you made a moment ago. Before, it could show the version from before it for a second or two.
* The page of a customer shows what is still open on a partly paid invoice, not only its total.
* The page of an invoice or quote shows a payment or an answer of the customer when you come back to its tab.
* A date that is none, such as 29 February 2027, is named below its field. Until now the field went back to the old date without a word.
* A customer that can't be deleted says why in your language: invoices, invoices in the trash, quotes or recurring invoices.
* A second payment with the same reference on an invoice, a username that is taken and a unit or category that exists say so. Until now the app only said that something went wrong on the server.
* A product that is only on quotes can be deleted: it is archived, like one on an invoice.

## Imports and backups

* **From Crater or InvoiceShelf:** their custom fields become [custom fields](/guide/migrate-from-crater#custom-fields) here, with their values. Until now the values went into the notes.
* **The customer import completes what is there.** A row for a customer you already have fills the fields that are empty and adds more email addresses. It overwrites nothing and skips exact repeats. Until now it made a second customer.
* **A backup of more than 10 MB can be restored.** The app refused it, although Settings said 500 MB.
* **The CSV imports of expenses and products read a decimal comma and dates such as 28.12.2026.** Until now 12,50 became 1250.00 and 1.234,56 became 1.23, and a price that could not be read became 0.00. An expense whose date was not written like 2026-12-28 was missing in the reports and in the files for your accountant, and imported expenses were always in US dollars. A row that can't be read is now named in the preview, with the reason. The update does not change what you have already imported: look through those expenses and products. If an invoice your customer has, or a tax return, was made from such an import, ask your accountant or tax office what to do.
* **Dates that can be read both ways:** when every date in a CSV file is like 05/12/2026, your date format decides, or your region if the format starts with the year. The preview now says how such a date is read, so look at it before you import.
* **CSV files from Excel:** names with letters such as ü, é or ş are now read correctly when Excel saved the file as a plain CSV. Until now they were damaged. A number such as 1.250 or 1,000 that can be read both ways is read the way the rest of the file, or your number format, writes numbers. The update doesn't change what you have already imported, so look through it.
* **More ways to write things in a CSV file are read:** amounts such as "S/. 12.50", dates such as "25. 12. 2026" and "5 déc. 2026", durations such as "90 minutes" and "1h30", and countries in capitals or without accents.
* **An imported invoice finds its customer in capitals too,** also with letters such as Ü, Ç or ı: "MÜLLER GMBH" in the file is your customer "Müller GmbH", and "YILDIZ" is "Yıldız". Until now the import made a second customer. The update does not join those you already have.
* **The import of invoices reads the status in German, French, Spanish and Turkish too,** such as "Bezahlt", "Payée", "Pagada" or "Ödendi". Until now it knew English words only. From a file with other words, drafts and cancelled invoices came in as unpaid, and so did paid ones when the file did not have the amount paid. The preview now names every status it does not know. The update does not change what you have already imported: if the statuses in your file were not in English, look for invoices there that were paid long ago, because the reminders you have switched on go out for them.
* **One invoice that the CSV import refuses no longer takes others with it.** When it was the first one of a new customer, all later invoices of that customer in the file failed too.
* The Crater and InvoiceShelf import takes less time and memory, lists what it does not copy, and says so when an upload breaks off. Reminders and automatic statements leave imported invoices alone for a day.
* Downloading the database takes less memory.

## Phones, tablets and browsers

* On a phone, the send dialog (#88), the reports, the invoice form and the plugin cards fit the screen.
* **Invoices and quotes can be read on a phone** without moving them sideways, on the page behind their link and in the preview, with every template. The lists of the app fit a phone too, and long names are no longer cut.
* On a tablet, the title of a list no longer gives way to the buttons beside it. On a phone, the buttons of the template editor no longer cover each other, and the dashboard fits iOS 16.0 to 16.3.
* **Long names, email addresses and invoice numbers, and amounts of millions, stay inside their card or table:** on the dashboard, on the pages of a customer, an invoice, a quote and your projects, in the customer portal and below an expired quote.
* On a phone, a quote that you billed in instalments shows the whole number of each invoice, and the payment terms of an invoice keep their distance from the label.
* Chrome 161, which comes out in January, writes forints, rupiahs, Colombian pesos, Pakistani rupees and some other currencies without decimals. Inkvoice decides that by itself now, so the screen keeps showing the amount of the document.
* **Invoice links, quote links and the customer portal open in a browser that blocks all cookies, and the app keeps working when the browser translates it.** Until now both ended on "Something went wrong".
* Amounts of many millions fit their cards in the reports and in time tracking too, and the numbers of a line no longer touch each other in the Minimal template.
* The axis of the cash-flow forecast writes amounts in short, such as €1.5M. From eight digits on it cut off the first ones.
* Screen readers say what the template editor, the portal link and the columns of buttons are.

## Other changes and fixes

* **Sign in with your email address** or your username, as you like. An address that several users have works only with the username.
* A browser tab that was open during the update can say "Something went wrong" on its next page. Click **Reload page**. What you save in it before that is saved. From 0.9.0 on, a tab loads the new version by itself.
* **PayPal gets its messages back exactly as it sent them** when Inkvoice asks whether they are real. A name with an umlaut could make this check fail. The customer had then approved the payment at PayPal, but no money was taken and the invoice stayed open. If a customer says they paid with PayPal, look into your PayPal account. If nothing arrived, ask them to pay again, and take off a late fee that came from this.
* **The app and your customers' links open faster on a slow connection.** The server sends its files compressed.
* With `SENTRY_DSN` set, error reports leave out the links of your customers' portal, in the server's reports and in the browser's. Reports from before the update can still have one, and it opens the portal, so delete them.
* **The plugin Bank statements stores the lines of a file you import:** names, texts and shortened account numbers. They are deleted 90 days after you book or ignore a line, or 12 months after the import if it is still open. The [docs](/features/plugins#bank-statements) say what is kept.
* **The health check of the container asks the port you set with `PORT`.** It always asked port 3000, so with another port the container stayed "unhealthy", and a proxy such as Traefik sent it no visitors. The app also has ten minutes for its first answer now, for the copy of a large database before an update.
* **A `SESSION_TTL` of more than 400 days** stopped everybody from signing in. It now counts as 400 days.
* Updated the router, Hono and Sentry packages to versions without known security advisories. We know of no way to reach your data through the old ones.

## API and webhooks

* The API answers `400` with the code `UNKNOWN_CURRENCY` when an invoice, a quote, a customer or an expense gets a currency that does not exist.
* **Bank statement import and API tokens.** A scoped API token now needs `invoices:write` next to `plugins:camt-import:write` to import a bank statement. If you use such a token, create a new one with both scopes.
* **Outgoing webhooks are signed**, and a failed delivery is sent again by itself, up to six times in about 31 hours, with the same `X-Inkvoice-Delivery` each time. Answer with a `2xx` status, and expect that an event can come twice. Your webhooks have a signing secret already: click the key next to one to make a new one and see it. [How to check it](/api/webhooks).
* An expense takes an optional `total`, what was paid with the tax in it. It is kept when it is at most 0.01 away from the amount plus tax, and the tax makes up for the rounding. Editing an expense no longer works its tax out again as long as the amount and the tax stay the same.
* Recurring expenses have their own routes, `/api/v1/recurring-expenses`, open to API tokens with the scopes of expenses. An expense says in `recurring_expense_id` which schedule it belongs to.
* An expense can have `distance`, `distance_unit` and `distance_rate` instead of an `amount`, which the server then works out. An update without them leaves them alone, unless it changes the amount: that makes it a normal expense. The CSV export has them in three new columns at the end. New line units `distance_km` and `distance_mi`, with their own unit codes in e-invoices. A unit "km" that you added yourself stays as it is.
* New webhook events: a payment came in (`payment.received`, once per invoice when a payment covers several, with the same `payment_group_id`), a customer was added (`customer.created`). `data` repeats the event in `action`, and has `custom_fields` if there are any.
* There can be up to 50 outgoing webhooks. If you have more, they keep working. One more is refused with `409` and the code `TOO_MANY_WEBHOOKS`.
* **Send again** on a delivery repeats it with the same number and time, and no longer adds a new line. Deliveries are kept for 30 days.
* `invoice.paid` now fires for every payment that settles an invoice: recorded, paid online or charged automatically. Until now it fired only for **Mark paid** on a single invoice. If you worked around that, check that nothing runs twice.
* Duplicating an invoice now sends `invoice.created`, and marking several as sent or voiding several sends `invoice.sent` or `invoice.voided` for each. Until now these sent nothing.
* New events `quote.accepted` and `quote.rejected`, and a new invoice status `written_off`.
* Payments have `surcharge_amount` and `surcharge_cards`, for the [card fee](/api/settings#card-fee). `payment.received` has `surcharge_amount` too, and it is not part of `amount`.
* Quotes have a `kind`: `quote` or `proforma`. `GET /quotes` still answers with quotes only. `kind=proforma` gives the pro forma invoices and `kind=all` both. It can't be changed later. [How it works](/api/quotes#pro-forma-invoices).
* For a business in Germany, a payment or a refund with the method `cash` gets `400` with `NO_CASH` or `NO_CASH_REFUND`. It is `CASH_NEEDS_COUNTRY` when no country is set, but the region or the VAT ID is German.
* Lines of quotes have `is_optional` and `is_selected`, and a quote with options has `total_with_options`. Send `is_optional: true` to make a line optional, and `option_ids` when you accept the quote: without them, a quote with options is refused. `quote.accepted` names what was taken in `chosen_options`. [How it works](/api/quotes#optional-lines).
* Invoices have `tax_rounding`: `rate` for new ones, `line` for those from before the update and their credit notes. It can't be set. If you work out totals yourself before you create an invoice, round the tax once per rate, as [the docs](/api/invoices#tax-rounding) show. The public config says so with `features.tax_per_rate`.
* Lines of invoices and quotes have a `kind`: `item`, `heading`, `text` or `subtotal`. The last three have quantity and price 0, so skip them when you count items. Send `kind` to create them. An update without any `kind` keeps them, as long as it sends their text and the quantity 0 back.
* Invoices and quotes have `markdown`: `1` when their descriptions, notes and payment terms are printed as Markdown. It can't be set, it comes from the setting `markdown_enabled`. The three texts are returned as typed.
* A time entry can have only a day: send `entry_day` (YYYY-MM-DD) and `duration_seconds` instead of `started_at`. Imported hours have it, and so do hours typed into the week view. Send `time_zone` with `from` and `to` when you list entries or read the summary, so that these are matched by their day. The list of time entries in the app shows 200 at a time.
* Time entries have `effective_rate`: their own rate, their project's or their customer's. `/plugins/time-tracker/customers/:id/rate` reads and sets the customer's rate. Changing the hours, project, rate or day of a billed entry, or deleting it, answers `409`.
* Invoice lines have `is_late_fee`: `1` on a line that a late fee added. Leave that line out when you copy an invoice's lines to a new one.
* Emitting an e-invoice, or downloading its XML, answers `422` with `vat_rounding` or `vat_rounding_credit_note` when the VAT is too far off: from 1.00, in the FatturaPA XML from 0.02.
* The FatturaPA XML answers `422` with `fatturapa_invoice_number` when the number has more than 20 characters, no digit, or a letter that has no form in A to Z.
* Invoices have `open_amount`. Use it instead of `total` less `amount_paid`, which leaves out credit notes. `available_credit` and `total_revenue` of a customer follow the rules under [What is open](#what-is-open).
* `POST /invoices/:id/einvoice/emit` no longer returns the PDF. Get it from `/invoices/:id/einvoices/:recordId/pdf`.
* The public invoice no longer has `exchange_rate`.
* An invoice number that is taken gets `409` instead of `500`. A payment on a credit note gets `400`, and a payment is only deleted on the invoice it belongs to.
* Signing in to an account with two-factor on answers `403` with the code `TWO_FACTOR_REQUIRED` and a challenge. API tokens keep working.
* `PUT /settings` with a new `base_currency` needs `base_currency_rate` once there are invoices or expenses. Without it you get `400` with the code `BASE_CURRENCY_RATE_MISSING`, and nothing is saved.
* An invoice or quote you read can be sent back as it is: `prices_include_tax` takes the `0` or `1` from the answer, with net prices. `true` still means gross prices.
* A credit note that takes more off its invoice than is left gets `409` with `CREDIT_LIMIT`, and `data` says how much can still be credited (`creditable_amount`, `currency`). Restoring, sending or refunding a credit note can get it too. In a batch, each entry of `errors` has the `code` and `data`.
* Changes to an invoice or quote in the trash get `409` with `IN_TRASH`. Until now they got `404` or went through. Editing or duplicating a credit note gets `400` with `CREDIT_NOTE`.
* Invoices have `discount_offer`, the early payment discount the customer sees, or `null`. **Recording a payment of exactly the reduced amount, dated up to the last day, now takes the discount by itself** on such an invoice. Send `apply_cash_discount: false` to record a partial payment instead.
* Invoices and quotes have `issued_locale`, the language they went out in: `null` before that, `none` for those from before the update. It can't be set.
* New: `PUT /auth/me` with `language` saves the interface language of the signed-in user, and `GET /auth/me` returns it. API tokens get `403`.
* New codes: a wrong password gets `401` with `INVALID_CREDENTIALS`, too many tries get `429` with `RATE_LIMITED`, a quote that can no longer be answered `400` with `QUOTE_CLOSED`, and a refused online payment `NOTHING_DUE`, `PAYMENT_PROCESSING` or `PAYMENT_UNAVAILABLE`. The texts and the status stay as they were.
* New: customers take `invoice_number_next`, and return `invoice_number_start`. `GET /customers/number-preview` shows the number before you save. Leaving the field out keeps what is set.
* The invoices of a quote's instalments can have a `unit_price` with more than two decimals (half of 0.05 is 0.025). The tax and the total of the last one can differ by a few cents from its lines, so take the amounts it returns and do not work them out again.
* `POST /invoices/group-payments` records one payment for several invoices, `GET /invoices/payable` lists what a customer can pay. A payment has `payment_group_id`. Deleting one of a group deletes all of them.
* `POST /invoices/consolidate` moves the drafts to the trash. The public invoice no longer has `consolidation`.
* `POST /invoices/:id/comments` now emails the message to the customer when their portal is on and they have an email address. `GET` says in `notice` whether it will, and the answer to `POST` has in `email` what became of it. The portal takes 10 messages in 10 minutes from one IP address, then answers `429`.
* `GET /public/portal/:token` has `settings` with `company_name` and `company_logo`, and its invoices have `type`, `share_token` and `message_count`. It also has `quotes`, `downloads` (what `invoices.zip` takes as `year` and `quarter`) and `amount_locale`, which the public invoice and quote have too. A `share_token` there can be one that works only while the portal does.
* `GET /public/portal/:token/invoices.zip` takes `quarter`, has PDFs where the server can print them, and answers `422` with `TOO_MANY_DOCUMENTS` for a year with more than 200 documents. It takes 10 downloads in 10 minutes from one IP address.
* `GET /public/portal/:token/invoices/:invoiceId/comments` has the name of your business as `author_name` on your own messages, no longer the login name of who wrote them.
* The CSV export of invoices has two more columns at the end, **Disputed Since** and **Written Off**.
* `DELETE /customers/:id` answers `409` with the code `CUSTOMER_IN_USE` and says in `data.by` what still needs the customer. `GET /dashboard/stats` has `unrated_invoices`.
* What the API returns for a customer, product, expense or schedule can be sent back without an error.
