import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import type { Navigator } from "react-router-dom";
import { putUp, whenSafe } from "@/hooks/use-unsaved-changes";

const navigator = { push() {}, replace() {}, go() {} } as unknown as Navigator;

describe("signing out with a form open", () => {
  const before = globalThis.window;
  beforeEach(() => {
    globalThis.window = { history: { state: null } } as unknown as typeof window;
  });
  afterEach(() => {
    globalThis.window = before;
  });

  let done = 0;
  const signOut = () => {
    done++;
  };
  beforeEach(() => {
    done = 0;
  });

  test("goes on at once when no form would lose anything", () => {
    whenSafe(signOut);
    expect(done).toBe(1);
    const takeDown = putUp({ blocks: () => false, ask: () => {} }, navigator);
    whenSafe(signOut);
    expect(done).toBe(2);
    takeDown();
  });

  test("waits until the form agrees", () => {
    let agree = () => {};
    const takeDown = putUp(
      {
        blocks: (to) => to === null,
        ask: (leave) => {
          agree = leave;
        },
      },
      navigator,
    );
    whenSafe(signOut);
    expect(done).toBe(0);
    agree();
    expect(done).toBe(1);
    takeDown();
    whenSafe(signOut);
    expect(done).toBe(2);
  });
});
