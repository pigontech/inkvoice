# Recurring Invoices

Automate invoice generation for subscription billing, retainers, or any regular billing cycle. [Expenses](#recurring-expenses) can repeat too.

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
   - **Auto-send generated invoices via email** (auto-send): email the generated invoice to the customer as soon as it is created, instead of leaving it a draft for you to review first.
   - **Charge the saved card automatically** (auto-bill): charge the customer's saved card automatically when the invoice is generated. The option shows once a customer is chosen, and stays disabled until that customer has a saved card (a card is saved from a "save this card" checkbox they see at checkout, see Online Payments). If the charge fails, or cannot even be attempted (for example the customer later removed their saved card, or the gateway is turned off in Settings), the customer is emailed a payment link instead of being invoiced silently.
5. Save

## How It Works

A background scheduler checks for due recurring invoices and automatically creates new invoices based on the template.

Monthly and yearly schedules keep their day of the month. Where a month is shorter, the invoice is made on its last day instead, and the next one is back on the day the schedule started on: a schedule on the 31st runs on 28 February, then on 31 March.

An invoice in a foreign currency gets the exchange rate of its own day when **Auto-fetch rates** is on in **Settings → General**. Otherwise it takes the rate you used last for that currency. See [Several currencies](./reports.md#several-currencies).

A profile left at its defaults (both auto-send and auto-bill off) only ever produces a draft, exactly as before. You review, edit, and publish it like any other invoice, nothing is sent or charged without you taking an action.

Turning on either toggle finalises the generated invoice right away (it is numbered, marked sent, and gets a shareable link), then:

- With auto-bill on, Inkvoice attempts to charge the customer's default saved card for the full balance. A successful charge marks the invoice paid, and the customer gets a [payment confirmation](./payments.md#payment-confirmations) with the invoice attached if you turned confirmations on. A failed charge (declined, requires authentication, no usable saved card, or the gateway cannot currently auto-bill) leaves the invoice as sent and emails the customer a payment link so they can pay by hand, and notifies you the same way. See Online Payments for the retry schedule that applies to a temporary decline.
- With auto-send on, the invoice is emailed to the customer as a normal delivery, unless auto-bill already emailed a payment link for the same invoice on a failed charge. That way the customer is never emailed twice for the same event.
- With both on and a charge that succeeds at once, the customer gets one email: the payment confirmation, with the invoice attached. It goes out even when payment confirmations are off in Settings, because it is the only email that brings the invoice. When the charge doesn't succeed at once (a declined card that is tried again, or a SEPA debit that settles days later), the invoice is emailed first, and the later payment is confirmed only if confirmations are on.

## Managing Recurring Invoices

| Action | Description |
|--------|-------------|
| **Pause** | Temporarily stop generating invoices |
| **Resume** | Resume a paused recurring invoice |
| **Generate now** | Immediately create the next invoice regardless of schedule |
| **Edit** | Change the customer, the template invoice, the next invoice date or the rest of the schedule for future invoices. To change the lines or the files, edit the template invoice. |
| **Delete** | Remove the recurring template (existing generated invoices are not affected) |

## Recurring Expenses

Rent, hosting, insurance: an expense that comes back can add itself.

1. Open **Expenses** and add the expense, or open one you already have
2. Turn on **Repeat this expense** and set **Repeat every** and, if there is one, the **End date**. The form lists the next three dates
3. Save

The expense you saved is the first one. On each following date Inkvoice adds a new one with the same vendor, category, description, amount, tax, currency, customer and notes. It is an expense like any other: change it, attach its receipt, bill it to the customer. A receipt is never copied. In a foreign currency each expense gets the exchange rate that is known when it is added.

The **Recurring** tab under **Expenses** lists the schedules with their next date. There you can edit, pause, resume or delete them:

- **Edit** changes the expenses still to come, never the ones that are there
- **Pause** and **Resume**: the dates in between are not made up for, and the schedule goes on with its next date
- **Delete** removes the schedule. The expenses it added stay

A [mileage expense](/features/expenses#mileage) can repeat too. The schedule copies its amount, not the distance.

A schedule on the 31st adds its expense on the last day of a shorter month and is back on the 31st after that: 31 January, 28 February, 31 March.

When Inkvoice was off for a while, it adds the expenses it missed, each with the date it was due, up to twelve per schedule in one go. The rest follows within the hour. The [activity log](./index.md) names what was added.
