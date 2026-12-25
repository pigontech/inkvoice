// Copying on a server that is opened by plain HTTP, where the browser has no `navigator.clipboard`.

import { afterEach, describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { copyText } from "@/lib/copy-text";

const TEXT = '{\n  "name": "Müller & Söhne"\n}';

const own = ["navigator", "document", "HTMLElement"].map(
  (name) => [name, Object.getOwnPropertyDescriptor(globalThis, name)] as const,
);
afterEach(() => {
  for (const [name, before] of own) {
    if (before) Object.defineProperty(globalThis, name, before);
    else Reflect.deleteProperty(globalThis, name);
  }
});

/** As much of an element as copying needs. */
class Stand {
  children: Stand[] = [];
  parent: Stand | null = null;
  style = {};
  value = "";
  selected = "";
  constructor(readonly role = "") {}
  append(child: Stand) {
    this.children.push(child);
    child.parent = this;
  }
  remove() {
    this.parent?.children.splice(this.parent.children.indexOf(this), 1);
  }
  closest(selector: string): Stand | null {
    if (this.role && selector.includes(`[role="${this.role}"]`)) return this;
    return this.parent?.closest(selector) ?? null;
  }
  focus() {
    page.activeElement = this;
  }
  select() {
    this.selected = this.value;
  }
  setSelectionRange(from: number, to: number) {
    this.selected = this.value.slice(from, to);
  }
}

let page: { activeElement: Stand };

/** A browser with a button in `place`, which has the focus. */
function browser(clipboard: unknown, takesFields: boolean, place = new Stand()) {
  const body = new Stand();
  body.append(place);
  const button = new Stand();
  place.append(button);
  const copied: string[] = [];
  const fieldsIn: Stand[] = [];
  page = { activeElement: button };
  const document = Object.assign(page, {
    body,
    createElement: () => new Stand(),
    execCommand: (command: string) => {
      const field = page.activeElement;
      if (field.parent) fieldsIn.push(field.parent);
      if (command === "copy" && takesFields) copied.push(field.selected);
      return takesFields;
    },
  });
  const values = { navigator: { clipboard }, document, HTMLElement: Stand };
  for (const [name, value] of Object.entries(values)) {
    Object.defineProperty(globalThis, name, { configurable: true, value });
  }
  /** Whether the page is as it was: no field left, the focus where it belongs. */
  const asBefore = () =>
    page.activeElement === button && body.children.length === 1 && place.children.length === 1;
  return { body, copied, fieldsIn, asBefore };
}

const refuses = { writeText: () => Promise.reject(new DOMException("no", "NotAllowedError")) };

describe("copyText", () => {
  test("takes the clipboard where the browser has one", async () => {
    const written: string[] = [];
    const { fieldsIn } = browser({ writeText: async (text: string) => written.push(text) }, true);
    await copyText(TEXT);
    expect(written).toEqual([TEXT]);
    expect(fieldsIn).toEqual([]);
  });

  test("goes through a field without HTTPS, and leaves nothing behind", async () => {
    const { body, copied, fieldsIn, asBefore } = browser(undefined, true);
    await copyText(TEXT);
    expect(copied).toEqual([TEXT]);
    expect(fieldsIn).toEqual([body]);
    expect(asBefore()).toBe(true);
  });

  test("goes through a field when the clipboard is refused", async () => {
    const { copied, asBefore } = browser(refuses, true);
    await copyText(TEXT);
    expect(copied).toEqual([TEXT]);
    expect(asBefore()).toBe(true);
  });

  test("puts the field into the open dialog or menu, which keeps the focus", async () => {
    for (const role of ["dialog", "menu"]) {
      const place = new Stand(role);
      const { copied, fieldsIn, asBefore } = browser(undefined, true, place);
      await copyText(TEXT);
      expect(copied).toEqual([TEXT]);
      expect(fieldsIn).toEqual([place]);
      expect(asBefore()).toBe(true);
    }
  });

  test("throws when neither works, so that the button can say so", async () => {
    for (const clipboard of [undefined, refuses]) {
      const { copied, asBefore } = browser(clipboard, false);
      await expect(copyText(TEXT)).rejects.toThrow("did not copy");
      expect(copied).toEqual([]);
      expect(asBefore()).toBe(true);
    }
  });
});

test("nothing else in the app calls the clipboard itself", () => {
  const root = join(import.meta.dir, "..");
  const callers = (readdirSync(root, { recursive: true }) as string[]).filter(
    (file) =>
      /\.tsx?$/.test(file) &&
      !file.startsWith("tests") &&
      /navigator\s*\??\.\s*clipboard/.test(readFileSync(join(root, file), "utf8")),
  );
  expect(callers).toEqual([join("lib", "copy-text.ts")]);
});
