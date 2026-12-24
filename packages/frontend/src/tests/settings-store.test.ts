// Owners and Admins load all of Settings; other roles may not, so they load
// the workspace defaults. Without them their invoices started in USD and
// without a due date (#85).

import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { ApiError, api } from "@/api/client";
import { pageGate } from "@/lib/page-gate";
import { useAuthStore } from "@/stores/auth.store";
import { useSettingsStore } from "@/stores/settings.store";

const signInAs = (role: string, id = "u1") =>
  useAuthStore.setState({
    isLoading: false,
    user: {
      id,
      username: "u1",
      email: null,
      display_name: null,
      is_admin: role === "Owner",
      role,
    },
  });

let all: ReturnType<typeof spyOn<typeof api, "getSettings">>;
let defaults: ReturnType<typeof spyOn<typeof api, "getWorkspaceDefaults">>;

beforeEach(() => {
  all = spyOn(api, "getSettings").mockResolvedValue({
    success: true,
    data: { currency: "EUR", company_iban: "DE89370400440532013000" },
  });
  defaults = spyOn(api, "getWorkspaceDefaults").mockResolvedValue({
    success: true,
    data: { currency: "EUR" },
  });
});

afterEach(() => {
  all.mockRestore();
  defaults.mockRestore();
  useAuthStore.setState({ user: null });
});

test("owners and Admins get all of Settings", async () => {
  for (const role of ["Owner", "Admin"]) {
    signInAs(role);
    await useSettingsStore.getState().fetchSettings();
    expect(useSettingsStore.getState().settings.company_iban).toBeTruthy();
  }
  expect(defaults).not.toHaveBeenCalled();
});

test("other roles get the workspace defaults and never ask for Settings", async () => {
  for (const role of ["Accountant", "Viewer", "ExternalAccountant"]) {
    signInAs(role);
    await useSettingsStore.getState().fetchSettings();
    expect(useSettingsStore.getState().settings).toEqual({ currency: "EUR" });
  }
  expect(all).not.toHaveBeenCalled();
});

describe("the first page", () => {
  const read = () => useSettingsStore.getState().fetchSettings();
  const gate = () => pageGate(useAuthStore.getState(), useSettingsStore.getState(), true);
  const lost = () => Promise.reject(new TypeError("Failed to fetch"));

  test("waits for Settings, and a new installation gets the first setup", async () => {
    signInAs("Owner");
    expect(gate()).toBe("wait");
    await read();
    expect(gate()).toBe("setup");
  });

  test("a workspace that is set up opens", async () => {
    all.mockResolvedValue({ success: true, data: { onboarding_completed: "true" } });
    signInAs("Owner");
    await read();
    expect(gate()).toBe("page");
    expect(pageGate(useAuthStore.getState(), useSettingsStore.getState(), false)).toBe("wait");
  });

  test("Settings that could not be read say nothing about the first setup", async () => {
    all.mockImplementation(lost);
    defaults.mockImplementation(lost);
    for (const role of ["Owner", "Admin", "Viewer"]) {
      signInAs(role, role);
      await read();
      expect(gate()).toBe("failed");
    }
    // The next try gets through.
    all.mockResolvedValue({ success: true, data: { onboarding_completed: "true" } });
    signInAs("Owner", "Viewer");
    await read();
    expect(gate()).toBe("page");
  });

  test("a server that doesn't answer is no reason to sign in again", async () => {
    const before = globalThis.window;
    globalThis.window = { location: { pathname: "/invoices" } } as typeof globalThis.window;
    const me = spyOn(api, "getMe");
    for (const [err, shows] of [
      [new TypeError("Failed to fetch"), "failed"],
      [new ApiError("Request failed", 502), "failed"],
      [new ApiError("Request failed", 404), "failed"],
      [new ApiError("Unauthorized", 401), "sign-in"],
      [new ApiError("Not available", 503), "sign-in"],
    ] as const) {
      me.mockRejectedValue(err);
      await useAuthStore.getState().checkAuth();
      expect(gate()).toBe(shows);
    }
    me.mockRestore();
    globalThis.window = before;
  });

  test("a later read that fails keeps what is there", async () => {
    all.mockResolvedValue({ success: true, data: { onboarding_completed: "true" } });
    signInAs("Owner");
    await read();
    all.mockImplementation(lost);
    await read();
    expect(gate()).toBe("page");
    expect(useSettingsStore.getState().settings).toEqual({ onboarding_completed: "true" });
  });
});

describe("the next one in the same tab", () => {
  const start = { settings: {}, isLoading: true, failed: false };
  const read = () => useSettingsStore.getState().fetchSettings();

  test("finds nothing of the one before, after signing out or signing in instead", async () => {
    for (const next of [null, "u2"]) {
      signInAs("Owner");
      await read();
      if (next) signInAs("Owner", next);
      else useAuthStore.setState({ user: null });
      expect(useSettingsStore.getState()).toMatchObject(start);
    }
  });

  test("nor does a late answer bring it", async () => {
    for (const late of [
      () => Promise.resolve({ success: true, data: { currency: "TRY" } }),
      () => Promise.reject(new TypeError("Failed to fetch")),
    ]) {
      all.mockImplementation(late);
      signInAs("Owner");
      const reading = read();
      useAuthStore.setState({ user: null });
      await reading;
      expect(useSettingsStore.getState()).toMatchObject(start);
    }
  });

  test("the same user signing in again keeps them", async () => {
    signInAs("Owner");
    await read();
    useAuthStore.setState({ token: null, signInAgain: true });
    signInAs("Owner");
    useAuthStore.setState({ signInAgain: false });
    expect(useSettingsStore.getState()).toMatchObject({ isLoading: false, failed: false });
    expect(useSettingsStore.getState().settings.currency).toBe("EUR");
  });
});
