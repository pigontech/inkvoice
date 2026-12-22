// Owners and Admins load all of Settings; other roles may not, so they load
// the workspace defaults. Without them their invoices started in USD and
// without a due date (#85).

import { afterEach, beforeEach, expect, spyOn, test } from "bun:test";
import { api } from "@/api/client";
import { useAuthStore } from "@/stores/auth.store";
import { useSettingsStore } from "@/stores/settings.store";

const signInAs = (role: string) =>
  useAuthStore.setState({
    user: {
      id: "u1",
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
  useSettingsStore.setState({ settings: {}, isLoading: true });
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
