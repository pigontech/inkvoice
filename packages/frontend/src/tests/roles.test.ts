import { describe, expect, test } from "bun:test";
import { userRole } from "@/lib/roles";

describe("userRole", () => {
  test("is Owner for an account with is_admin, whatever role is stored", () => {
    expect(userRole({ role: "Admin", is_admin: 1 })).toBe("Owner");
    expect(userRole({ role: "Viewer", is_admin: true })).toBe("Owner");
    expect(userRole({ role: null, is_admin: 1 })).toBe("Owner");
    expect(userRole({ is_admin: 1 })).toBe("Owner");
  });

  test("is the stored role for everybody else", () => {
    expect(userRole({ role: "Admin", is_admin: 0 })).toBe("Admin");
    expect(userRole({ role: "ExternalAccountant", is_admin: false })).toBe("ExternalAccountant");
  });

  test("is Viewer without either, and for nobody", () => {
    expect(userRole({ role: null, is_admin: 0 })).toBe("Viewer");
    expect(userRole(null)).toBe("Viewer");
    expect(userRole(undefined)).toBe("Viewer");
  });
});
