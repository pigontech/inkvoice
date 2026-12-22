import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  setSystemTime,
  test,
} from "bun:test";
import { unlinkSync } from "node:fs";
import { closeDatabase, getDb, initDatabase } from "../database/connection";
import { runMigrations } from "../database/migrations";
import { hashToken } from "../services/api-token.service";
import {
  answerLoginChallenge,
  checkTwoFactorCode,
  clearTwoFactorLock,
  createLoginChallenge,
  disableTwoFactor,
  enableTwoFactor,
  replaceRecoveryCodes,
  startTwoFactorSetup,
  twoFactorStatus,
} from "../services/two-factor.service";
import { createUser, deleteUser, updateUser } from "../services/user.service";
import { resetEnvCache } from "../utils/env";
import { appCode } from "./fixtures/authenticator";

const TEST_DB = "./data/test-two-factor-service.db";
const SECRET = "test-secret-key-that-is-at-least-32-chars-long";
const MINUTE = 60_000;
let userCount = 0;
let user: { id: string; username: string };
let key: string;
let recoveryCodes: string[];

async function newUser(): Promise<{ id: string; username: string }> {
  return (await createUser({
    username: `user-${++userCount}`,
    password: "a-long-enough-password",
  })) as unknown as { id: string; username: string };
}

function turnOn(who: { id: string; username: string }): { key: string; recoveryCodes: string[] } {
  const setup = startTwoFactorSetup(who);
  if (!setup) throw new Error("already on");
  const result = enableTwoFactor(who.id, appCode(setup.secret));
  if (!result.ok) throw new Error(result.reason);
  return { key: setup.secret, recoveryCodes: result.recoveryCodes };
}

function row(table: string, userId = user.id) {
  return getDb().query(`SELECT * FROM ${table} WHERE user_id = ?`).all(userId) as Record<
    string,
    unknown
  >[];
}

function sessionVersion(userId = user.id): number {
  return (
    getDb().query("SELECT session_version AS v FROM users WHERE id = ?").get(userId) as {
      v: number;
    }
  ).v;
}

function challenge(who = user): string {
  const made = createLoginChallenge({ id: who.id, session_version: sessionVersion(who.id) });
  if (!made) throw new Error("two-factor is off");
  return made.challenge;
}

/** Moves the clock on, in milliseconds. */
function wait(ms: number): void {
  setSystemTime(new Date(Date.now() + ms));
}

/** A code the app never shows around now. */
function wrongCode(): string {
  const near = new Set([-2, -1, 0, 1, 2].map((steps) => appCode(key, steps)));
  return ["000000", "111111", "222222", "333333", "444444", "555555"].find((c) => !near.has(c))!;
}

beforeAll(() => {
  process.env.DATABASE_PATH = TEST_DB;
  process.env.JWT_SECRET = SECRET;
  resetEnvCache();
  for (const suffix of ["", "-wal", "-shm"]) {
    try {
      unlinkSync(`${TEST_DB}${suffix}`);
    } catch {}
  }
  initDatabase();
  runMigrations();
});

beforeEach(async () => {
  setSystemTime(new Date("2026-06-01T12:00:00Z"));
  user = await newUser();
  ({ key, recoveryCodes } = turnOn(user));
  // The code that turned it on is used up; start in a step of its own.
  wait(MINUTE);
});

afterEach(() => {
  process.env.JWT_SECRET = SECRET;
  resetEnvCache();
});

afterAll(() => {
  setSystemTime();
  closeDatabase();
  for (const suffix of ["", "-wal", "-shm"]) {
    try {
      unlinkSync(`${TEST_DB}${suffix}`);
    } catch {}
  }
});

describe("turning it on", () => {
  test("stores no key, code or challenge in the clear", () => {
    const token = challenge();
    const stored = JSON.stringify([
      row("user_two_factor"),
      row("user_recovery_codes"),
      row("login_challenges"),
    ]);
    expect(stored).not.toContain(key);
    expect(stored).not.toContain(token);
    for (const code of recoveryCodes) {
      expect(stored).not.toContain(code);
      expect(stored).not.toContain(code.replaceAll("-", ""));
    }
  });

  test("gives ten recovery codes without lookalikes", () => {
    expect(new Set(recoveryCodes).size).toBe(10);
    for (const code of recoveryCodes) {
      expect(code).toMatch(/^[a-hjkmnp-z2-9]{4}(-[a-hjkmnp-z2-9]{4}){2}$/);
    }
    expect(twoFactorStatus(user.id)).toEqual({
      enabled: true,
      enabled_at: "2026-06-01T12:00:00.000Z",
      recovery_codes_left: 10,
    });
  });

  test("counts for nothing until the first code was confirmed", async () => {
    const half = await newUser();
    startTwoFactorSetup(half);
    expect(twoFactorStatus(half.id)).toEqual({
      enabled: false,
      enabled_at: null,
      recovery_codes_left: 0,
    });
    expect(createLoginChallenge(half)).toBeNull();
    expect(enableTwoFactor(half.id, "000")).toEqual({ ok: false, reason: "wrong" });
    expect(twoFactorStatus(half.id).enabled).toBe(false);
  });

  test("a second start replaces the first key", async () => {
    const other = await newUser();
    const first = startTwoFactorSetup(other)!;
    const second = startTwoFactorSetup(other)!;
    expect(enableTwoFactor(other.id, appCode(first.secret))).toEqual({
      ok: false,
      reason: "wrong",
    });
    expect(enableTwoFactor(other.id, appCode(second.secret)).ok).toBe(true);
  });

  test("a setup ends after half an hour, and a new one starts over", async () => {
    const other = await newUser();
    const setup = startTwoFactorSetup(other)!;
    wait(30 * MINUTE);
    expect(enableTwoFactor(other.id, appCode(setup.secret))).toEqual({
      ok: false,
      reason: "not_started",
    });
    const again = startTwoFactorSetup(other)!;
    wait(29 * MINUTE);
    expect(enableTwoFactor(other.id, appCode(again.secret)).ok).toBe(true);
  });

  test("a setup ends with the tenth wrong code, and a new one counts from zero", async () => {
    const other = await newUser();
    const wrongTimes = (times: number) =>
      Array.from({ length: times }, () => enableTwoFactor(other.id, "000"));
    startTwoFactorSetup(other);
    expect(wrongTimes(9)).toEqual(Array(9).fill({ ok: false, reason: "wrong" }));
    const second = startTwoFactorSetup(other)!;
    expect(wrongTimes(9)).toEqual(Array(9).fill({ ok: false, reason: "wrong" }));
    expect(wrongTimes(1)).toEqual([{ ok: false, reason: "not_started" }]);
    expect(enableTwoFactor(other.id, appCode(second.secret))).toEqual({
      ok: false,
      reason: "not_started",
    });
    expect(row("user_two_factor", other.id)).toEqual([]);
  });

  test("wrong codes of the setup don't count towards the lock", async () => {
    const other = await newUser();
    const setup = startTwoFactorSetup(other)!;
    for (let i = 0; i < 9; i++) enableTwoFactor(other.id, "000");
    expect(enableTwoFactor(other.id, appCode(setup.secret)).ok).toBe(true);
    expect(checkTwoFactorCode(other.id, "000")).toEqual({ ok: false, reason: "wrong" });
  });

  test("can't be started or confirmed again while it is on", () => {
    const before = row("user_two_factor");
    expect(startTwoFactorSetup(user)).toBeNull();
    expect(enableTwoFactor(user.id, appCode(key))).toEqual({ ok: false, reason: "already_on" });
    expect(row("user_two_factor")).toEqual(before);
  });

  test("can't be confirmed without a start, or after JWT_SECRET changed", async () => {
    const other = await newUser();
    expect(enableTwoFactor(other.id, "123456")).toEqual({ ok: false, reason: "not_started" });
    const setup = startTwoFactorSetup(other)!;
    process.env.JWT_SECRET = "another-secret-that-is-at-least-32-chars-long";
    resetEnvCache();
    expect(enableTwoFactor(other.id, appCode(setup.secret))).toEqual({
      ok: false,
      reason: "not_started",
    });
  });

  test("the code that turned it on does not sign in as well", async () => {
    const other = await newUser();
    const on = turnOn(other);
    expect(checkTwoFactorCode(other.id, appCode(on.key))).toEqual({ ok: false, reason: "wrong" });
  });
});

describe("app codes", () => {
  test("work once", () => {
    const code = appCode(key);
    expect(checkTwoFactorCode(user.id, code)).toEqual({ ok: true, method: "app" });
    expect(checkTwoFactorCode(user.id, code)).toEqual({ ok: false, reason: "wrong" });
    wait(30_000);
    expect(checkTwoFactorCode(user.id, appCode(key))).toEqual({ ok: true, method: "app" });
  });

  test("work with spaces, a step early and a step late, and no further", () => {
    const code = appCode(key, -1);
    expect(checkTwoFactorCode(user.id, ` ${code.slice(0, 3)} ${code.slice(3)} `).ok).toBe(true);
    expect(checkTwoFactorCode(user.id, appCode(key, 1)).ok).toBe(true);
    wait(5 * MINUTE);
    expect(checkTwoFactorCode(user.id, appCode(key, -2)).ok).toBe(false);
    expect(checkTwoFactorCode(user.id, appCode(key, 2)).ok).toBe(false);
  });

  test("an older code does not work after a newer one", () => {
    expect(checkTwoFactorCode(user.id, appCode(key, 1)).ok).toBe(true);
    expect(checkTwoFactorCode(user.id, appCode(key)).ok).toBe(false);
  });

  test("of somebody else don't work", async () => {
    const other = await newUser();
    const on = turnOn(other);
    wait(MINUTE);
    expect(checkTwoFactorCode(user.id, appCode(on.key)).ok).toBe(false);
  });

  test("a key copied to another user's row does not open there", async () => {
    const other = await newUser();
    turnOn(other);
    getDb().run(
      "UPDATE user_two_factor SET secret = (SELECT secret FROM user_two_factor WHERE user_id = ?) WHERE user_id = ?",
      [user.id, other.id],
    );
    wait(MINUTE);
    expect(checkTwoFactorCode(other.id, appCode(key)).ok).toBe(false);
  });

  test("stop when JWT_SECRET changes, while recovery codes go on", () => {
    process.env.JWT_SECRET = "another-secret-that-is-at-least-32-chars-long";
    resetEnvCache();
    expect(checkTwoFactorCode(user.id, appCode(key))).toEqual({ ok: false, reason: "wrong" });
    expect(checkTwoFactorCode(user.id, recoveryCodes[0])).toEqual({
      ok: true,
      method: "recovery_code",
      codesLeft: 9,
    });
  });
});

describe("recovery codes", () => {
  test("each works once, however it is typed", () => {
    const typed = [
      (code: string) => code,
      (code: string) => code.toUpperCase(),
      (code: string) => code.replaceAll("-", ""),
      (code: string) => ` ${code.replaceAll("-", " ")} `,
    ];
    recoveryCodes.forEach((code, i) => {
      expect(checkTwoFactorCode(user.id, typed[i % typed.length](code))).toEqual({
        ok: true,
        method: "recovery_code",
        codesLeft: 9 - i,
      });
      expect(checkTwoFactorCode(user.id, code).ok).toBe(false);
    });
    expect(twoFactorStatus(user.id).recovery_codes_left).toBe(0);
  });

  test("of somebody else don't work", async () => {
    const other = await newUser();
    const on = turnOn(other);
    expect(checkTwoFactorCode(user.id, on.recoveryCodes[0]).ok).toBe(false);
    expect(checkTwoFactorCode(other.id, on.recoveryCodes[0]).ok).toBe(true);
  });

  test("new ones replace the old ones", () => {
    const fresh = replaceRecoveryCodes(user.id);
    expect(fresh).toHaveLength(10);
    expect(checkTwoFactorCode(user.id, recoveryCodes[0]).ok).toBe(false);
    expect(checkTwoFactorCode(user.id, fresh[0]).ok).toBe(true);
  });
});

describe("the lock", () => {
  function wrongTimes(times: number) {
    let last = checkTwoFactorCode(user.id, wrongCode());
    for (let i = 1; i < times; i++) last = checkTwoFactorCode(user.id, wrongCode());
    return last;
  }

  test("comes after ten wrong codes in a row, and refuses the right one", () => {
    expect(wrongTimes(9)).toEqual({ ok: false, reason: "wrong" });
    expect(wrongTimes(1)).toEqual({ ok: false, reason: "locked", retryAfter: 15 * 60 });
    wait(14 * MINUTE);
    expect(checkTwoFactorCode(user.id, appCode(key))).toEqual({
      ok: false,
      reason: "locked",
      retryAfter: 60,
    });
    wait(MINUTE);
    expect(checkTwoFactorCode(user.id, appCode(key)).ok).toBe(true);
  });

  test("a right code in between starts the count again", () => {
    wrongTimes(9);
    expect(checkTwoFactorCode(user.id, appCode(key)).ok).toBe(true);
    expect(wrongTimes(9)).toEqual({ ok: false, reason: "wrong" });
  });

  test("lasts twice as long each time, a day at most", () => {
    const minutes: number[] = [];
    for (let i = 0; i < 9; i++) {
      const result = wrongTimes(10);
      if (result.ok || result.reason !== "locked") throw new Error("not locked");
      minutes.push(result.retryAfter / 60);
      wait(result.retryAfter * 1000);
    }
    expect(minutes).toEqual([15, 30, 60, 120, 240, 480, 960, 1440, 1440]);
  });

  test("lets a recovery code in, which ends it", () => {
    wrongTimes(10);
    expect(checkTwoFactorCode(user.id, "aaaa-aaaa-aaaa")).toEqual({ ok: false, reason: "wrong" });
    expect(checkTwoFactorCode(user.id, recoveryCodes[0]).ok).toBe(true);
    expect(checkTwoFactorCode(user.id, appCode(key)).ok).toBe(true);
    expect(wrongTimes(10)).toMatchObject({ retryAfter: 15 * 60 });
  });

  test("ends with a new password", async () => {
    wrongTimes(10);
    await updateUser(user.id, { password: "another-long-password" });
    expect(checkTwoFactorCode(user.id, appCode(key)).ok).toBe(true);
  });

  test("other changes to the user leave it", async () => {
    wrongTimes(10);
    await updateUser(user.id, { display_name: "New name" });
    expect(checkTwoFactorCode(user.id, appCode(key))).toMatchObject({ reason: "locked" });
  });

  test("is written to the activity log once", () => {
    wrongTimes(10);
    checkTwoFactorCode(user.id, appCode(key));
    const entries = getDb()
      .query(
        "SELECT user_name, metadata FROM activity_log WHERE action = 'two_factor_locked' AND user_id = ?",
      )
      .all(user.id);
    expect(entries).toEqual([{ user_name: user.username, metadata: '{"minutes":15}' }]);
  });
});

describe("the challenge", () => {
  const expired = { ok: false, reason: "expired" } as const;

  test("is only made when two-factor is on", async () => {
    expect(createLoginChallenge(await newUser())).toBeNull();
    disableTwoFactor(user.id);
    expect(createLoginChallenge(user)).toBeNull();
  });

  test("answers once, and names its user", () => {
    const token = challenge();
    const code = appCode(key);
    expect(answerLoginChallenge(token, code)).toMatchObject({ ok: true, userId: user.id });
    wait(30_000);
    expect(answerLoginChallenge(token, appCode(key))).toEqual(expired);
  });

  test("two with the same code: one gets in", () => {
    const code = appCode(key);
    const answers = [challenge(), challenge()].map((token) => answerLoginChallenge(token, code));
    expect(answers.map((a) => a.ok)).toEqual([true, false]);
  });

  test("does not take another user's code", async () => {
    const other = await newUser();
    const on = turnOn(other);
    wait(MINUTE);
    const token = challenge();
    expect(answerLoginChallenge(token, appCode(on.key))).toEqual({ ok: false, reason: "wrong" });
    expect(answerLoginChallenge(token, on.recoveryCodes[0])).toEqual({
      ok: false,
      reason: "wrong",
    });
    expect(answerLoginChallenge(token, appCode(key))).toMatchObject({ ok: true, userId: user.id });
  });

  test("lasts five minutes", () => {
    const early = challenge();
    wait(5 * MINUTE - 1);
    expect(answerLoginChallenge(early, appCode(key)).ok).toBe(true);
    const late = challenge();
    wait(5 * MINUTE);
    expect(answerLoginChallenge(late, appCode(key))).toEqual(expired);
  });

  test("is gone after five wrong codes", () => {
    const token = challenge();
    for (let i = 0; i < 4; i++) {
      expect(answerLoginChallenge(token, wrongCode())).toEqual({ ok: false, reason: "wrong" });
    }
    expect(answerLoginChallenge(token, wrongCode())).toEqual(expired);
    expect(answerLoginChallenge(token, appCode(key))).toEqual(expired);
  });

  test("stays for a recovery code when the lock begins", () => {
    for (let i = 0; i < 5; i++) answerLoginChallenge(challenge(), wrongCode());
    const token = challenge();
    for (let i = 0; i < 4; i++) answerLoginChallenge(token, wrongCode());
    expect(answerLoginChallenge(token, wrongCode())).toMatchObject({ reason: "locked" });
    expect(answerLoginChallenge(token, appCode(key))).toMatchObject({ reason: "locked" });
    expect(answerLoginChallenge(token, recoveryCodes[0]).ok).toBe(true);
  });

  test("a made up or empty one is expired", () => {
    expect(answerLoginChallenge("nonsense", appCode(key))).toEqual(expired);
    expect(answerLoginChallenge("", appCode(key))).toEqual(expired);
  });

  test("ends when the password changes, the account is deactivated or two-factor goes off", async () => {
    const beforePassword = challenge();
    await updateUser(user.id, { password: "another-long-password" });
    expect(answerLoginChallenge(beforePassword, appCode(key))).toEqual(expired);

    const beforeDeactivation = challenge();
    await updateUser(user.id, { is_active: 0 });
    expect(answerLoginChallenge(beforeDeactivation, appCode(key))).toEqual(expired);
    await updateUser(user.id, { is_active: 1 });
    expect(answerLoginChallenge(beforeDeactivation, appCode(key))).toEqual(expired);

    const beforeOff = challenge();
    disableTwoFactor(user.id);
    ({ key } = turnOn(user));
    wait(MINUTE);
    expect(answerLoginChallenge(beforeOff, appCode(key))).toEqual(expired);
  });

  test("old ones are deleted when a new one is made", () => {
    challenge();
    challenge();
    expect(row("login_challenges")).toHaveLength(2);
    wait(6 * MINUTE);
    const token = challenge();
    expect(row("login_challenges").map((r) => r.token_hash)).toEqual([hashToken(token)]);
  });
});

test("turning it off removes everything, and says whether it was on", () => {
  challenge();
  expect(disableTwoFactor(user.id)).toBe(true);
  for (const table of ["user_two_factor", "user_recovery_codes", "login_challenges"]) {
    expect(row(table)).toEqual([]);
  }
  expect(disableTwoFactor(user.id)).toBe(false);
});

test("a user can be deleted with two-factor on", () => {
  challenge();
  expect(deleteUser(user.id, "somebody-else")).toEqual({ success: true });
  for (const table of ["user_two_factor", "user_recovery_codes", "login_challenges"]) {
    expect(row(table)).toEqual([]);
  }
});

test("clearing the lock of somebody without two-factor does nothing", async () => {
  clearTwoFactorLock((await newUser()).id);
});
