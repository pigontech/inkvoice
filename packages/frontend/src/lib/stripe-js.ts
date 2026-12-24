// Stripe's card form. It has to come from Stripe and is never part of our own
// files, so it is loaded when a customer opens the form and not before. The
// types are the few things used here.

const SRC = "https://js.stripe.com/endive/stripe.js";

export interface StripeError {
  type: string;
  /** For the customer, in the language of the form. */
  message?: string;
}

export interface StripeElements {
  create(type: "payment", options: object): StripeElement;
  submit(): Promise<{ error?: StripeError }>;
}

export interface StripeElement {
  mount(on: HTMLElement): void;
  on(event: "ready" | "loaderror", listener: () => void): void;
  destroy(): void;
}

export interface StripeJs {
  elements(options: object): StripeElements;
  createPaymentMethod(options: {
    elements: StripeElements;
  }): Promise<{ error?: StripeError; paymentMethod?: { id: string } }>;
  handleNextAction(options: { clientSecret: string }): Promise<{ error?: StripeError }>;
}

type StripeConstructor = (publishableKey: string, options: object) => StripeJs;

const loaded = () => (window as unknown as { Stripe?: StripeConstructor }).Stripe;

/** Loads Stripe's script once. Rejects when it is blocked or out of reach. */
export async function loadStripe(publishableKey: string, locale: string): Promise<StripeJs> {
  if (!loaded()) {
    await new Promise<void>((resolve, reject) => {
      const script = document.createElement("script");
      script.src = SRC;
      script.onload = () => resolve();
      script.onerror = () => {
        script.remove();
        reject(new Error("Stripe.js did not load"));
      };
      document.head.append(script);
    });
  }
  const Stripe = loaded();
  if (!Stripe) throw new Error("Stripe.js did not load");
  return Stripe(publishableKey, { locale });
}
