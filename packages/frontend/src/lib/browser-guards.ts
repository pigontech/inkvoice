// Two things a customer's browser does that ended every page on "Something went
// wrong". main.tsx imports this module before all others, so that none of them
// meets the storage or the page without it.

/** A storage that lasts until the page is closed. */
function memoryStorage(values: Map<string, string>): Storage {
  return {
    get length() {
      return values.size;
    },
    key: (index) => [...values.keys()][index] ?? null,
    getItem: (key) => values.get(String(key)) ?? null,
    setItem: (key, value) => {
      values.set(String(key), String(value));
    },
    removeItem: (key) => {
      values.delete(String(key));
    },
    clear: () => values.clear(),
  };
}

/** What is in a full storage, which can still be read. */
function readable(target: Window, name: "localStorage" | "sessionStorage"): Map<string, string> {
  try {
    return new Map(Object.entries(target[name]));
  } catch {
    return new Map();
  }
}

/**
 * A browser that blocks all cookies throws as soon as somebody reads
 * `window.localStorage`, and a full storage throws on `setItem`. The app only
 * keeps preferences there, so the memory of the page will do.
 */
export function guardStorage(target: Window): void {
  for (const name of ["localStorage", "sessionStorage"] as const) {
    try {
      target[name].setItem("inkvoice_probe", "1");
      target[name].removeItem("inkvoice_probe");
    } catch {
      const value = memoryStorage(readable(target, name));
      Object.defineProperty(target, name, { configurable: true, value });
    }
  }
}

/**
 * A browser that translates the page takes React's text nodes out of it and puts
 * `<font>` elements in their place. When React then removes such a text, or puts
 * something before it, the DOM throws. Both functions only differ where it would
 * have: https://github.com/facebook/react/issues/11538
 */
export function guardTranslation(prototype: Node): void {
  const { insertBefore, removeChild } = prototype;
  prototype.removeChild = function <T extends Node>(this: Node, child: T): T {
    return child.parentNode === this ? (removeChild.call(this, child) as T) : child;
  };
  prototype.insertBefore = function <T extends Node>(this: Node, node: T, before: Node | null): T {
    // At the end rather than not at all: it can be an error message.
    const place = before && before.parentNode !== this ? null : before;
    return insertBefore.call(this, node, place) as T;
  };
}

// The tests import the functions without a browser.
if (typeof window !== "undefined") guardStorage(window);
if (typeof Node !== "undefined") guardTranslation(Node.prototype);
