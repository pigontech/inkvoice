import { type ReactNode, useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { CardFeeLines } from "@/components/invoices/CardFeeLines";
import { Button } from "@/components/ui/button";
import { useTranslation } from "@/i18n";
import {
  type CardFeeNotice,
  type CardPaymentSummary,
  COLORADO_NOTICE,
  formatFeePercent,
} from "@/lib/card-fee";
import { payProblem } from "@/lib/portal-payment";
import {
  loadStripe,
  type StripeElement,
  type StripeElements,
  type StripeJs,
} from "@/lib/stripe-js";
import { formatCurrency } from "@/lib/utils";

interface Props {
  shareToken: string;
  notice: CardFeeNotice;
  currency: string;
  business: string;
  /** Goes to Stripe's page, where a card has no fee: for when the form here doesn't work. */
  payOnStripesPage: () => void;
  /** Reads the invoice again, after what is to be paid on it has changed. */
  onChanged: () => void;
  /** Another payment is being opened. */
  busy: boolean;
  /** The buttons of the other ways to pay. */
  children?: ReactNode;
}

/** The look of our own fields, for the form that Stripe draws in its frame. */
function appearance() {
  const style = getComputedStyle(document.documentElement);
  const color = (name: string) => style.getPropertyValue(`--${name}`).trim();
  return {
    theme: document.documentElement.classList.contains("dark") ? "night" : "stripe",
    variables: {
      colorPrimary: color("brand"),
      colorBackground: color("card"),
      colorText: color("foreground"),
      colorDanger: color("destructive"),
    },
  };
}

/**
 * Paying an invoice by card where the business adds a card fee: it is said
 * first, then the card is typed into Stripe's form, then the customer sees
 * what this card costs and only then pays. The other ways to pay stay in reach.
 */
export function CardFeePayment({
  shareToken,
  notice,
  currency,
  business,
  payOnStripesPage,
  onChanged,
  busy,
  children,
}: Props) {
  const { t, language } = useTranslation();
  const [step, setStep] = useState<"start" | "card" | "summary" | "over">("start");
  const [ready, setReady] = useState(false);
  const [working, setWorking] = useState(false);
  const [problem, setProblem] = useState("");
  const [summary, setSummary] = useState<CardPaymentSummary | null>(null);
  const form = useRef<HTMLDivElement>(null);
  const summaryRef = useRef<HTMLDivElement>(null);
  const stripe = useRef<{ js: StripeJs; elements: StripeElements; card: StripeElement }>(null);
  const money = (amount: number) => formatCurrency(amount, currency);

  useEffect(() => () => stripe.current?.card.destroy(), []);
  useEffect(() => {
    if (summary && step === "summary") summaryRef.current?.focus();
  }, [step, summary]);

  function close() {
    stripe.current?.card.destroy();
    stripe.current = null;
    setReady(false);
    setProblem("");
    setStep("start");
  }

  function leaveForStripe() {
    close();
    payOnStripesPage();
  }

  async function open() {
    setStep("card");
    setProblem("");
    try {
      const js = await loadStripe(notice.publishable_key, language);
      if (!form.current) return;
      const elements = js.elements({
        mode: "payment",
        amount: notice.stripe_amount,
        currency: currency.toLowerCase(),
        paymentMethodCreation: "manual",
        allowedPaymentMethodTypes: ["card"],
        appearance: appearance(),
      });
      const card = elements.create("payment", {
        // Cards are all there is to choose, so their fields are open.
        layout: { type: "tabs", defaultCollapsed: false },
        // A wallet or a saved card of Stripe's would pay without the summary.
        wallets: { applePay: "never", googlePay: "never", link: "never" },
      });
      card.on("ready", () => {
        setReady(true);
        form.current?.closest("form")?.scrollIntoView({ block: "nearest" });
      });
      card.on("loaderror", leaveForStripe);
      card.mount(form.current);
      stripe.current = { js, elements, card };
    } catch (err) {
      console.error("Stripe's card form did not open", err);
      leaveForStripe();
    }
  }

  /** Asks the server; a code of undefined is an answer that never came. */
  async function ask(what: string, body: object) {
    try {
      const res = await fetch(`/api/v1/public/invoices/${shareToken}/card/${what}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      return (await res.json()) as { success: boolean; code?: string; data?: any };
    } catch {
      return { success: false, code: what === "prepare" ? undefined : "PAYMENT_UNCONFIRMED" };
    }
  }

  /** Works out what the typed card costs, and shows it. */
  async function check(): Promise<void> {
    if (!stripe.current) return;
    const { js, elements } = stripe.current;
    setWorking(true);
    setProblem("");
    try {
      // What is wrong or missing in the fields stands beside them.
      if ((await elements.submit()).error) return setStep("card");
      const { error, paymentMethod } = await js.createPaymentMethod({ elements });
      if (!paymentMethod) {
        setStep("card");
        return setProblem(error?.message ?? t(payProblem("CARD_DECLINED")));
      }
      const answer = await ask("prepare", { payment_method: paymentMethod.id });
      if (!answer.success) return refused(answer.code);
      setSummary(answer.data);
      setStep("summary");
    } finally {
      setWorking(false);
    }
  }

  async function pay() {
    if (!stripe.current || !summary) return;
    const { payment_intent } = summary;
    setWorking(true);
    setProblem("");
    try {
      let answer = await ask("confirm", { payment_intent });
      if (answer.data?.status === "requires_action") {
        // The bank asks the customer. What came of it, the server hears from Stripe.
        await stripe.current.js.handleNextAction({ clientSecret: answer.data.client_secret });
        answer = await ask("finish", { payment_intent });
      }
      if (!answer.success) return await refused(answer.code);
      if (answer.data.status === "requires_action") return await refused("CARD_DECLINED");
      window.location.assign(`/payment/success?token=${shareToken}`);
    } finally {
      setWorking(false);
    }
  }

  async function refused(code?: string): Promise<void> {
    switch (code) {
      case "CARD_FORM_UNAVAILABLE":
        return leaveForStripe();
      case "AMOUNT_CHANGED":
        toast.info(t(payProblem(code)));
        onChanged();
        return await check();
      case "NOTHING_DUE":
      case "PAYMENT_PROCESSING":
      case "PAYMENT_UNCONFIRMED":
        // Nobody should try again before they looked at the invoice.
        setStep("over");
        break;
      default:
        setStep("card");
    }
    setProblem(t(payProblem(code)));
  }

  const credit = notice.cards === "credit";
  return (
    <section aria-label={t("public.pay_by_card")} className="mx-auto w-full max-w-xl px-4 py-6">
      {step !== "summary" && step !== "over" && (
        <div className="space-y-2">
          <p>
            {t(credit ? "public.card_fee_notice_credit" : "public.card_fee_notice_all", {
              business,
              percent: formatFeePercent(notice.percent),
              fee: money(notice.fee),
              total: money(notice.total),
            })}
          </p>
          {notice.colorado && <p lang="en">{COLORADO_NOTICE}</p>}
        </div>
      )}

      {step === "start" && (
        <div className="flex flex-wrap justify-center gap-3 pt-6">
          <button
            type="button"
            onClick={open}
            disabled={busy}
            className="px-8 py-3 border border-brand-edge bg-brand text-brand-foreground font-semibold rounded-lg hover:bg-brand-hover disabled:opacity-50 text-lg"
          >
            {t("public.pay_by_card")}
          </button>
          {children}
        </div>
      )}

      {/* The form stays while the summary shows, so that nobody types a card twice. */}
      <form
        hidden={step !== "card"}
        onSubmit={(e) => {
          e.preventDefault();
          void check();
        }}
        className="pt-6"
      >
        {!ready && step === "card" && (
          <output className="flex justify-center py-6">
            <div className="animate-spin h-6 w-6 border-4 border-primary border-t-transparent rounded-full" />
            <span className="sr-only">{t("common.loading")}</span>
          </output>
        )}
        {problem && step === "card" && (
          <p
            role="alert"
            ref={(e) => e?.scrollIntoView({ block: "nearest" })}
            className="pb-4 text-sm text-destructive"
          >
            {problem}
          </p>
        )}
        <div ref={form} />
        <div className="flex flex-wrap gap-3 pt-6">
          <Button type="submit" size="lg" disabled={!ready || working}>
            {t("public.card_continue")}
          </Button>
          <Button type="button" size="lg" variant="outline" disabled={working} onClick={close}>
            {t("public.pay_another_way")}
          </Button>
        </div>
      </form>

      {step === "summary" && summary && (
        <div ref={summaryRef} tabIndex={-1} className="space-y-4 outline-none">
          {summary.fee > 0 ? (
            <>
              <CardFeeLines payment={summary} percent={summary.percent} currency={currency} />
              <p>
                {t(
                  summary.cards === "credit"
                    ? "public.card_fee_summary_credit"
                    : "public.card_fee_summary_all",
                  { business },
                )}
              </p>
              {summary.colorado && <p lang="en">{COLORADO_NOTICE}</p>}
            </>
          ) : (
            <p>{t("public.card_fee_none", { amount: money(summary.amount) })}</p>
          )}
          <div className="flex flex-wrap gap-3 pt-2">
            <Button type="button" size="lg" disabled={working} onClick={pay}>
              {t("public.pay_amount", { amount: money(summary.total) })}
            </Button>
            <Button
              type="button"
              size="lg"
              variant="outline"
              disabled={working}
              onClick={() => setStep("card")}
            >
              {t("public.use_another_card")}
            </Button>
            <Button type="button" size="lg" variant="outline" disabled={working} onClick={close}>
              {t("public.pay_another_way")}
            </Button>
          </div>
        </div>
      )}

      {step === "over" && (
        <p role="alert" className="text-center">
          {problem}
        </p>
      )}
    </section>
  );
}
