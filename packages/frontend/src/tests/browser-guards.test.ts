// A browser that blocks all cookies, one whose storage is full, and one that translates the page.

import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { guardStorage, guardTranslation } from "@/lib/browser-guards";

describe("a browser's storage", () => {
  /** Every use of the storage that the app has. */
  function use(storage: Storage) {
    storage.setItem("theme", "dark");
    storage.setItem("inkvoice-lang", "de");
    expect(storage.getItem("theme")).toBe("dark");
    expect(storage.getItem("nothing")).toBeNull();
    storage.removeItem("theme");
    expect(storage.getItem("theme")).toBeNull();
    expect(storage.length).toBe(1);
    expect(storage.key(0)).toBe("inkvoice-lang");
    expect(storage.key(1)).toBeNull();
    storage.clear();
    expect(storage.length).toBe(0);
  }

  test("that throws when it is read is replaced", () => {
    const blocked = () => {
      throw new DOMException("Access is denied for this document.", "SecurityError");
    };
    const target = Object.defineProperties(
      {},
      {
        localStorage: { configurable: true, get: blocked },
        sessionStorage: { configurable: true, get: blocked },
      },
    ) as Window;
    guardStorage(target);
    use(target.localStorage);
    use(target.sessionStorage);
  });

  test("that is switched off is replaced", () => {
    const target = { localStorage: null, sessionStorage: null } as unknown as Window;
    guardStorage(target);
    use(target.localStorage);
    use(target.sessionStorage);
  });

  test("that is full keeps what is in it", () => {
    class Full {
      theme = "dark";
      getItem() {}
      setItem() {
        throw new DOMException("The quota has been exceeded.", "QuotaExceededError");
      }
      removeItem() {}
    }
    const target = { localStorage: new Full(), sessionStorage: new Full() } as unknown as Window;
    guardStorage(target);
    expect(target.localStorage.getItem("theme")).toBe("dark");
    expect(target.localStorage.length).toBe(1);
    use(target.sessionStorage);
  });

  test("that works stays, without a trace", () => {
    const values = new Map<string, string>();
    const own = {
      setItem: (key: string, value: string) => values.set(key, value),
      removeItem: (key: string) => values.delete(key),
    };
    const target = { localStorage: own, sessionStorage: own } as unknown as Window;
    guardStorage(target);
    expect(target.localStorage).toBe(own as unknown as Storage);
    expect(target.sessionStorage).toBe(own as unknown as Storage);
    expect(values.size).toBe(0);
  });

  test("is looked at before any other module loads", () => {
    const main = readFileSync(new URL("../main.tsx", import.meta.url), "utf8");
    expect(main.match(/^import .*$/m)?.[0]).toBe('import "./lib/browser-guards";');
  });
});

describe("a page that the browser translates", () => {
  /** As much of the DOM as the two functions need. It throws where the DOM does. */
  class Stand {
    parentNode: Stand | null = null;
    childNodes: Stand[] = [];
    constructor(
      readonly name: string,
      ...children: Stand[]
    ) {
      for (const child of children) this.insertBefore(child, null);
    }
    removeChild(child: Stand) {
      if (child.parentNode !== this) throw new DOMException("no child", "NotFoundError");
      this.childNodes.splice(this.childNodes.indexOf(child), 1);
      child.parentNode = null;
      return child;
    }
    insertBefore(node: Stand, before: Stand | null) {
      if (before && before.parentNode !== this) throw new DOMException("no child", "NotFoundError");
      node.parentNode?.removeChild(node);
      this.childNodes.splice(before ? this.childNodes.indexOf(before) : Infinity, 0, node);
      node.parentNode = this;
      return node;
    }
    get names() {
      return this.childNodes.map(({ name }) => name).join(" ");
    }
  }

  /** A button "[icon] Save", after the browser has put its own element in place of the text. */
  function translated() {
    // A class of its own, so that the first test sees it without the guard.
    class Guarded extends Stand {}
    const text = new Stand("Save");
    const button = new Guarded("button", new Stand("icon"), text);
    button.insertBefore(new Stand("font"), text);
    button.removeChild(text);
    return { button, text, guard: () => guardTranslation(Guarded.prototype as unknown as Node) };
  }

  test("throws without the guard", () => {
    const { button, text } = translated();
    expect(() => button.removeChild(text)).toThrow("no child");
    expect(() => button.insertBefore(new Stand("spinner"), text)).toThrow("no child");
  });

  test("goes on when a text is removed that is no longer there", () => {
    const { button, text, guard } = translated();
    guard();
    expect(button.removeChild(text)).toBe(text);
    expect(button.names).toBe("icon font");
  });

  test("shows what should have come before such a text", () => {
    const { button, text, guard } = translated();
    guard();
    const spinner = new Stand("spinner");
    expect(button.insertBefore(spinner, text)).toBe(spinner);
    expect(button.names).toBe("icon font spinner");
  });

  test("everything else is as before", () => {
    const { button, guard } = translated();
    guard();
    const [icon, font] = button.childNodes;
    button.insertBefore(new Stand("spinner"), font);
    expect(button.names).toBe("icon spinner font");
    button.insertBefore(new Stand("dot"), null);
    expect(button.names).toBe("icon spinner font dot");
    expect(button.removeChild(icon)).toBe(icon);
    expect(icon.parentNode).toBeNull();
    expect(button.names).toBe("spinner font dot");
  });
});
