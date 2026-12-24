// "Generate now" clicked twice made two invoices, and sent or charged both.

import { expect, test } from "bun:test";
import { oneAtATime } from "@/hooks/use-one-at-a-time";

/** An action that ends when the test says so. */
function slow() {
  const { promise, resolve, reject } = Promise.withResolvers<unknown>();
  const runs = { times: 0 };
  const action = () => {
    runs.times++;
    return promise;
  };
  return { action, runs, resolve, reject };
}

test("a second click does nothing while the first one runs, a later one works", async () => {
  let shown: string[] = [];
  const run = oneAtATime((running) => {
    shown = [...running];
  });
  const { action, runs, resolve } = slow();
  const first = run("a", action);
  await run("a", action);
  expect(runs.times).toBe(1);
  expect(shown).toEqual(["a"]);
  resolve(undefined);
  await first;
  expect(shown).toEqual([]);
  await run("a", action);
  expect(runs.times).toBe(2);
});

test("other buttons keep working", async () => {
  let shown: string[] = [];
  const run = oneAtATime((running) => {
    shown = [...running];
  });
  const [a, b] = [slow(), slow()];
  run("a", a.action);
  run("b", b.action);
  expect([a.runs.times, b.runs.times]).toEqual([1, 1]);
  expect(shown).toEqual(["a", "b"]);
});

test("after a failure it can be tried again", async () => {
  const run = oneAtATime(() => {});
  const { action, runs, reject } = slow();
  const first = run("a", action);
  reject(new Error("No"));
  expect(await first.catch((err: Error) => err.message)).toBe("No");
  await run("a", async () => runs.times++);
  expect(runs.times).toBe(2);
});

test("an action that goes to another page is not run again before that is there", async () => {
  const run = oneAtATime(() => {});
  const { action, runs, resolve } = slow();
  resolve("leaving");
  await run("a", action);
  await run("a", action);
  expect(runs.times).toBe(1);
});
