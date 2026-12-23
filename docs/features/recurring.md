# Recurring Invoices

Automate invoice generation for subscription billing, retainers, or any regular billing cycle.

## Creating a Recurring Invoice

1. Navigate to **Recurring invoices** and click **New**
2. Select a customer, then pick one of their invoices as the template. Each new invoice copies its lines, currency, language, template, discounts, notes, payment terms, tags and [files](./invoices.md#files), and goes to the same email addresses. A [late fee](./invoices.md#late-fees) that was added to the template is not copied. An [early payment discount](./invoices.md#early-payment-discount-skonto) goes along with schedules created in Inkvoice 0.8.0 or later; an older one goes on without it until you save it. Invoices that are charged automatically do not offer it. A customer without invoices needs one first.

   When the template has files for the customer, the form names them: they go along with every new invoice. Take a timesheet or another file for one month only off the template, or switch off **Customer can see this file** there. The list of recurring invoices names them too.
3. Set the schedule:
   - **Repeat every**: a number and a unit, such as 1 month, 2 weeks, or 3 months for a quarterly invoice
   - **Start date**: when the first invoice should be created
   - **End date**: optional; the last invoice is the one on or before this date

   Under the dates the form lists the next three invoice dates, and says when the schedule ends after them.
4. Optionally turn on:
   - **Auto-send**: email the generated invoice to the customer as soon as it is created, instead of leaving it a draft for you to review first.
   - **Auto-bill**: charge the customer's saved card automatically when the invoice is generated. The option shows once a customer is chosen, and stays disabled until that customer has a saved card (a card is saved from a "save this card" checkbox they see at checkout, see Online Payments). If the charge fails, or cannot even be attempted (for example the customer later removed their saved card, or the gateway is turned off in Settings), the customer is emailed a payment link instead of being invoiced silently.
5. Save

## How It Works

A background scheduler checks for due recurring invoices and automatically creates new invoices based on the template.

Monthly and yearly schedules keep their day of the month. Where a month is shorter, the invoice is made on its last day instead, and later invoices follow that new day: a schedule on the 31st runs on 28 February, then on 28 March.

An invoice in a foreign currency gets the exchange rate of its own day when **Auto-fetch rates** is on in **Settings → General**. Otherwise it takes the rate you used last for that currency. See [Several currencies](./reports.md#several-currencies).

A profile left at its defaults (both Auto-send and Auto-bill off) only ever produces a draft, exactly as before. You review, edit, and publish it like any other invoice, nothing is sent or charged without you taking an action.

Turning on either toggle finalises the generated invoice right away (it is numbered, marked sent, and gets a shareable link), then:

- With **Auto-bill** on, Inkvoice attempts to charge the customer's default saved card for the full balance. A successful charge marks the invoice paid, and the customer gets a [payment confirmation](./payments.md#payment-confirmations) with the invoice attached if you turned confirmations on. A failed charge (declined, requires authentication, no usable saved card, or the gateway cannot currently auto-bill) leaves the invoice as sent and emails the customer a payment link so they can pay by hand, and notifies you the same way. See Online Payments for the retry schedule that applies to a temporary decline.
- With **Auto-send** on, the invoice is emailed to the customer as a normal delivery, unless Auto-bill already emailed a payment link for the same invoice on a failed charge. That way the customer is never emailed twice for the same event.
- With both on and a charge that succeeds at once, the customer gets one email: the payment confirmation, with the invoice attached. It goes out even when payment confirmations are off in Settings, because it is the only email that brings the invoice. When the charge doesn't succeed at once (a declined card that is tried again, or a SEPA debit that settles days later), the invoice is emailed first, and the later payment is confirmed only if confirmations are on.

## Managing Recurring Invoices

| Action | Description |
|--------|-------------|
| **Pause** | Temporarily stop generating invoices |
| **Resume** | Resume a paused recurring invoice |
| **Generate now** | Immediately create the next invoice regardless of schedule |
| **Edit** | Change the customer, the template invoice, the next invoice date or the rest of the schedule for future invoices. To change the lines or the files, edit the template invoice. |
| **Delete** | Remove the recurring template (existing generated invoices are not affected) |
