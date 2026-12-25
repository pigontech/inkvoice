// On a slow device "1234" typed right after Tab became "234": the text was selected a frame
// later, with the first digit in it, and the second digit replaced it.

import { afterEach, beforeEach, expect, test } from "bun:test";
import { selectOnEntry } from "@/lib/select-on-entry";

const real = {
  requestAnimationFrame: globalThis.requestAnimationFrame,
  cancelAnimationFrame: globalThis.cancelAnimationFrame,
};
let frames: Map<number, () => void>;

beforeEach(() => {
  let last = 0;
  frames = new Map();
  globalThis.requestAnimationFrame = (run) => {
    frames.set(++last, () => run(0));
    return last;
  };
  globalThis.cancelAnimationFrame = (id) => {
    frames.delete(id);
  };
});
afterEach(() => {
  Object.assign(globalThis, real);
});

function nextFrame() {
  const due = [...frames.values()];
  frames.clear();
  for (const run of due) run();
}

/** A field with "10.00" in it. What is typed replaces the text while it is selected. */
function field() {
  const it = {
    text: "10.00",
    selected: false,
    select() {
      it.selected = true;
    },
  };
  const entry = selectOnEntry();
  const type = (digit: string) => {
    entry.keyPressed(it);
    it.text = it.selected ? digit : it.text + digit;
    it.selected = false;
  };
  return { it, entry, type };
}

test("the text is selected in the next frame, and what is typed replaces it", () => {
  const { it, entry, type } = field();
  entry.entered(it);
  expect(it.selected).toBe(false);
  nextFrame();
  expect(it.selected).toBe(true);
  for (const digit of "1234") type(digit);
  expect(it.text).toBe("1234");
});

test("keys that are faster than the next frame stay", () => {
  const { it, entry, type } = field();
  entry.entered(it);
  type("1");
  nextFrame();
  for (const digit of "234") type(digit);
  nextFrame();
  expect(it.text).toBe("1234");
});

test("a field that was left before the next frame is not selected", () => {
  const { it, entry } = field();
  entry.entered(it);
  entry.left();
  nextFrame();
  expect(it.selected).toBe(false);
});
