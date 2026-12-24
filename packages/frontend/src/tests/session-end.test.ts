import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { ApiError, api, getAuthToken, setAuthToken } from "@/api/client";
import { putUpDialog, whenSafe } from "@/hooks/use-unsaved-changes";
import { formatApiError } from "@/lib/format-api-error";
import { pluginFetch } from "@/plugins/api";
import { useAuthStore } from "@/stores/auth.store";

const maria = { id: "maria", username: "maria", email: null, display_name: null, is_admin: true };
const tom = { ...maria, id: "tom", username: "tom" };

const realFetch = globalThis.fetch;
/** What the server answers, by path. Everything else gets a 401, as after the end of a session. */
let answers: Record<string, () => Response | Promise<Response>>;
const ended = () =>
  Response.json({ success: false, error: "Invalid or expired token" }, { status: 401 });
const ok = (data: unknown) => Response.json({ success: true, data });

const state = () => useAuthStore.getState();
let takeDown: (() => void) | null = null;
/** A dialog with something typed into it. Its question is answered with `agree()`. */
let agree: (() => void) | null = null;
const typeSomething = () => {
  takeDown = putUpDialog((leave) => {
    agree = leave;
  });
};

beforeEach(() => {
  answers = {};
  globalThis.fetch = (async (url: string) =>
    (answers[url.replace("/api/v1", "")] ?? ended)()) as unknown as typeof fetch;
  setAuthToken("first");
  useAuthStore.setState({
    user: maria,
    token: "first",
    isLoading: false,
    signInAgain: false,
    pagesKey: 0,
  });
});

afterEach(() => {
  takeDown?.();
  takeDown = null;
  agree = null;
  globalThis.fetch = realFetch;
  setAuthToken(null);
  useAuthStore.setState({ user: null, token: null, signInAgain: false, pagesKey: 0 });
});

const signIn = (user = maria) => {
  answers["/auth/login"] = () => ok({ token: "second", user });
  return state().login(user.username, "password");
};

describe("the session has ended", () => {
  test("with nothing to lose, the app goes to the sign-in page", async () => {
    await api.listCustomers().catch(() => {});
    expect(state()).toMatchObject({ user: null, token: null, signInAgain: false });
  });

  test("with something typed, the page stays and the sign-in page opens over it", async () => {
    typeSomething();
    await api.listCustomers().catch(() => {});
    expect(state()).toMatchObject({ user: maria, token: null, signInAgain: true });
    expect(getAuthToken()).toBeNull();
  });

  test("so it does while something is saved, which takes the guard of a form down", async () => {
    await api.createCustomer({ name: "Harbor Coffee" }).catch(() => {});
    expect(state().signInAgain).toBe(true);
  });

  test("and when the bell is the first to hear of it while something is saved", async () => {
    let answer = (_: Response) => {};
    answers["/customers"] = () => new Promise<Response>((resolve) => (answer = resolve));
    const saving = api.createCustomer({ name: "Harbor Coffee" }).catch(() => {});
    await api.getMe().catch(() => {});
    expect(state().signInAgain).toBe(true);
    answer(ended());
    await saving;
  });

  test("a plugin's page notices it as well", async () => {
    await pluginFetch("/plugins/time-tracker/entries", { method: "POST", body: "{}" }).catch(
      () => {},
    );
    expect(state().signInAgain).toBe(true);
  });

  test("a preview and a download notice it as well", async () => {
    for (const ask of [
      () => api.previewInvoice("a"),
      () => api.previewQuote("a"),
      () => api.previewStatement("a", "2026-01-01", "2026-12-31"),
      () => api.downloadPdf("/invoices/a/pdf"),
      () => api.downloadDatevExport({}),
    ]) {
      setAuthToken("first");
      useAuthStore.setState({ user: maria });
      await ask().catch(() => {});
      expect(state().user).toBeNull();
    }
  });

  test("a support session ends as before", async () => {
    useAuthStore.setState({
      user: { ...maria, impersonation: { impersonator_id: "ops", reason: null } },
    });
    typeSomething();
    await api.createCustomer({ name: "Harbor Coffee" }).catch(() => {});
    expect(state()).toMatchObject({ user: null, signInAgain: false });
  });

  test("a wrong password is no end of a session", async () => {
    answers["/auth/login"] = () =>
      Response.json({ success: false, code: "INVALID_CREDENTIALS" }, { status: 401 });
    const refused = await state()
      .login("maria", "wrong")
      .catch((err: unknown) => err);
    expect(state().user).toBe(maria);
    expect(formatApiError(refused, (key) => key)).toBe("auth.invalid_credentials");
  });

  test("the server's words for it are not shown", () => {
    const refused = new ApiError("Session ended (please log in again)", 401);
    expect(formatApiError(refused, (key) => key)).toBe("common.error_session_expired");
  });
});

describe("signing in again", () => {
  test("goes on in the page, and nothing on it is loaded again", async () => {
    typeSomething();
    await api.listCustomers().catch(() => {});
    await signIn({ ...maria });
    expect(state()).toMatchObject({ token: "second", signInAgain: false, pagesKey: 0 });
    expect(state().user).toBe(maria);
    expect(getAuthToken()).toBe("second");
  });

  test("starts the pages afresh when nothing is left in them", async () => {
    await api.createCustomer({ name: "Harbor Coffee" }).catch(() => {});
    await signIn();
    expect(state()).toMatchObject({ signInAgain: false, pagesKey: 1 });
  });

  test("shows another user nothing of what was typed", async () => {
    typeSomething();
    await api.listCustomers().catch(() => {});
    await signIn(tom);
    expect(state()).toMatchObject({ user: tom, signInAgain: false, pagesKey: 1 });
  });

  test("in another tab counts, once somebody has", async () => {
    typeSomething();
    await api.listCustomers().catch(() => {});
    await state().checkOtherTab();
    expect(state().signInAgain).toBe(true);
    answers["/auth/me"] = () => ok({ ...maria });
    await state().checkOtherTab();
    expect(state()).toMatchObject({ signInAgain: false, pagesKey: 0 });
    expect(state().user).toBe(maria);
  });

  test("is not undone by a late answer to the session before", async () => {
    let answer = (_: Response) => {};
    answers["/customers"] = () => new Promise<Response>((resolve) => (answer = resolve));
    typeSomething();
    const late = api.listCustomers().catch(() => {});
    await api.getMe().catch(() => {});
    await signIn();
    answer(ended());
    await late;
    expect(state()).toMatchObject({ token: "second", signInAgain: false });
    expect(getAuthToken()).toBe("second");
  });

  test("the usual way leaves the pages alone", async () => {
    useAuthStore.setState({ user: null, token: null });
    await signIn();
    expect(state()).toMatchObject({ user: maria, pagesKey: 0 });
  });
});

test("logging out instead asks the dialog first", async () => {
  typeSomething();
  await api.listCustomers().catch(() => {});
  let left: Promise<void> | null = null;
  whenSafe(() => {
    left = state().logout();
  });
  expect(state().signInAgain).toBe(true);
  expect(left).toBeNull();
  agree?.();
  await left;
  expect(state()).toMatchObject({ user: null, signInAgain: false });
});
