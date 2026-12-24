import { formatPercent } from "@/lib/utils";

// The fee that a business passes on to customers who pay by card, as the pages
// of an invoice show it. The server works out every amount.

/** Which cards the fee is for: credit cards only, or debit cards too. */
export type CardFeeCards = "credit" | "all";

interface CardFeeAmounts {
  cards: CardFeeCards;
  /** What is paid on the invoice, the fee and both together. */
  amount: number;
  fee: number;
  total: number;
}

/** The highest fee on an invoice, which its page says before anybody clicks. */
export interface CardFeeNotice extends CardFeeAmounts {
  percent: number;
  /** Whether the law of Colorado wants its own sentence. */
  colorado: boolean;
  /** `amount` in the smallest unit, for Stripe's form. */
  stripe_amount: number;
  publishable_key: string;
}

/** What a card that the customer typed in would be charged. */
export interface CardPaymentSummary extends CardFeeAmounts {
  payment_intent: string;
  /** Null when Stripe allowed less than the percent. */
  percent: number | null;
  colorado: boolean;
}

/** A card payment of the invoice that had a fee. */
export type CardFeePaid = CardFeeAmounts;

/** A fee's percent with the decimals it has: "3%", "2.9%" or "%2,75". */
export function formatFeePercent(percent: number): string {
  return formatPercent(percent, String(percent).split(".")[1]?.length ?? 0);
}

/** The sentence that the law of Colorado prescribes, word for word and in English everywhere. */
export const COLORADO_NOTICE =
  "To cover the cost of processing a credit or charge card transaction, and pursuant to section 5-2-212, Colorado Revised Statutes, a seller or lessor may impose a processing surcharge in an amount not to exceed 2% of the total payment made for goods or services purchased or leased by use of a credit or charge card. A seller or lessor shall not impose a processing surcharge on payments made by use of cash, a check, or a debit card or redemption of a gift card.";
