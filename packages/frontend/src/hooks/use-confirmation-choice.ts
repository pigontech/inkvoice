import { useCallback, useState } from "react";
import { useCan } from "@/hooks/use-can";
import { useSettingsStore } from "@/stores/settings.store";

/**
 * The choice to email the customer that a payment arrived. It starts as the
 * workspace's setting says and stays as the user leaves it until `reset`.
 *
 * It is not offered when nothing could go out: email is not set up, the
 * customer has no address, or the role may not send. `value` is undefined
 * then, and the server goes by the setting.
 */
export function useConfirmationChoice(
  /** Who it would go to; left out when that differs, as in bulk. */
  recipients?: string[],
  /** Off for a payment that brings no money, until the user ticks it. */
  suggested = true,
) {
  const canSend = useCan()("invoices", "publish");
  const settings = useSettingsStore((s) => s.settings);
  const [choice, setChoice] = useState<boolean | null>(null);

  const reset = useCallback(() => setChoice(null), []);
  const offered =
    canSend && settings.email_configured === "true" && (!recipients || recipients.length > 0);
  const checked = choice ?? (suggested && settings.payment_confirmation_enabled === "true");
  return {
    offered,
    checked,
    setChecked: setChoice,
    reset,
    value: offered ? checked : undefined,
  };
}
