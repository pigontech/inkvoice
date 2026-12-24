/** What the pages behind the sign-in show: themselves, or what has to come first. */
export type PageGate = "wait" | "sign-in" | "failed" | "setup" | "page";

export function pageGate(
  auth: { user: { is_admin: boolean } | null; isLoading: boolean; unreachable: boolean },
  store: { settings: Record<string, string>; isLoading: boolean; failed: boolean },
  /** Dates and amounts follow the formats from Settings, so pages wait for them. */
  formatsReady: boolean,
): PageGate {
  if (auth.isLoading || (auth.user && (store.isLoading || !formatsReady))) return "wait";
  // Somebody may well be signed in when nothing answers.
  if (!auth.user) return auth.unreachable ? "failed" : "sign-in";
  // Without Settings nothing says whether the first setup is done.
  if (store.failed) return "failed";
  if (auth.user.is_admin && store.settings.onboarding_completed !== "true") return "setup";
  return "page";
}
