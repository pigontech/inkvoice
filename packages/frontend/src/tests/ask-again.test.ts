// A read that meets a short gap is asked again: a page that lost one of its
// answers was half empty and did not say so.

import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { ApiError, api, request, setAuthToken } from "@/api/client";
import { askAgainAfter } from "@/lib/read-again";
import { pluginFetch } from "@/plugins/api";

const realFetch = globalThis.fetch;
const realNow = performance.now;
const waits = [...askAgainAfter];

type Answer = () => Response | Promise<Response>;
/** What the tries meet, one after the other; the last one stays. */
let answers: Answer[];
let sent: { method: string; token: string | null }[];

const ok = () => Response.json({ success: true, data: ["VAT"] });
const gone = () => {
  throw new TypeError("Failed to fetch");
};
const proxy = (status: number) => () =>
  new Response("<html>Bad gateway</html>", { status, headers: { "Content-Type": "text/html" } });
const app = (status: number) => () => Response.json({ success: false, error: "No" }, { status });

beforeEach(() => {
  sent = [];
  askAgainAfter.splice(0, waits.length, 0, 0);
  setAuthToken("token");
  globalThis.fetch = (async (_url: string, options: RequestInit) => {
    sent.push({
      method: options.method ?? "GET",
      token: new Headers(options.headers).get("authorization"),
    });
    options.signal?.throwIfAborted();
    return (answers.length > 1 ? answers.shift() : answers[0])!();
  }) as unknown as typeof fetch;
});

afterEach(() => {
  globalThis.fetch = realFetch;
  performance.now = realNow;
  askAgainAfter.splice(0, waits.length, ...waits);
  setAuthToken(null);
});

const failure = (asking: Promise<unknown>) =>
  asking.then(
    () => null,
    (err: unknown) => err,
  );

describe("a read that meets a gap", () => {
  for (const [name, gap] of [
    ["no answer", gone],
    ["a proxy's 502", proxy(502)],
    ["a proxy's 503", proxy(503)],
  ] as const) {
    test(`${name}: once or twice, and the page gets its answer`, async () => {
      for (const gaps of [[gap], [gap, gap]]) {
        sent = [];
        answers = [...gaps, ok];
        expect((await api.listTaxDefinitions()).data as unknown).toEqual(["VAT"]);
        expect(sent).toHaveLength(gaps.length + 1);
      }
    });
  }

  test("three times, and the error is the one of before", async () => {
    answers = [gone];
    expect(await failure(api.listTaxDefinitions())).toBeInstanceOf(TypeError);
    expect(sent).toHaveLength(3);

    sent = [];
    answers = [proxy(502)];
    expect(await failure(api.listTaxDefinitions())).toMatchObject({
      status: 502,
      message: "Request failed",
    });
    expect(sent).toHaveLength(3);
  });

  test("a plugin's page asks again as well, and saves once", async () => {
    answers = [gone, ok];
    expect((await pluginFetch<{ data: unknown }>("/plugins/x/entries")).data).toEqual(["VAT"]);
    sent = [];
    answers = [gone];
    await failure(pluginFetch("/plugins/x/entries", { method: "POST", body: "{}" }));
    expect(sent).toHaveLength(1);
  });

  test("each try has the session of its moment", async () => {
    answers = [
      () => {
        setAuthToken("second");
        return gone();
      },
      ok,
    ];
    await api.listTaxDefinitions();
    expect(sent.map((s) => s.token)).toEqual(["Bearer token", "Bearer second"]);
  });
});

test("the pages behind a customer's link read the same way, and send once", async () => {
  const pages = ["PublicInvoice", "PublicQuote", "PaymentSuccess"].map((page) =>
    Bun.file(`${import.meta.dir}/../pages/${page}.tsx`).text(),
  );
  for (const page of await Promise.all(pages)) {
    const calls = [...page.matchAll(/(readAgain\(\(\) =>\s*)?\bfetch\([^\n]*/g)];
    expect(calls.length).toBeGreaterThan(0);
    // What is sent opens an object with the method.
    for (const [call, again] of calls) expect(!!again).toBe(!call.endsWith("{"));
  }
});

describe("is asked once", () => {
  test("whatever changes something", async () => {
    for (const method of ["POST", "PUT", "PATCH", "DELETE"]) {
      for (const gap of [gone, proxy(502), proxy(503)]) {
        sent = [];
        answers = [gap, ok];
        expect(await failure(request("/customers", { method }))).not.toBeNull();
        expect(sent).toHaveLength(1);
      }
    }
  });

  test("when the app itself has answered, or a proxy gave up on it", async () => {
    for (const answer of [
      app(502),
      app(503),
      app(500),
      app(404),
      app(401),
      proxy(504),
      proxy(500),
      proxy(429),
    ]) {
      sent = [];
      setAuthToken("token");
      answers = [answer, ok];
      expect(await failure(api.listTaxDefinitions())).toBeInstanceOf(ApiError);
      expect(sent).toHaveLength(1);
    }
  });

  test("when somebody called it off, before or after the gap", async () => {
    const before = new AbortController();
    before.abort();
    answers = [ok];
    expect(await failure(request("/tax", { signal: before.signal }))).toMatchObject({
      name: "AbortError",
    });
    expect(sent).toHaveLength(1);

    sent = [];
    const during = new AbortController();
    answers = [
      () => {
        during.abort();
        return gone();
      },
      ok,
    ];
    expect(await failure(request("/tax", { signal: during.signal }))).not.toBeNull();
    expect(sent).toHaveLength(1);
  });

  test("when it took ten seconds", async () => {
    let now = 0;
    performance.now = () => now;
    answers = [
      () => {
        now += 10_000;
        return proxy(502)();
      },
      ok,
    ];
    expect(await failure(api.listTaxDefinitions())).toMatchObject({ status: 502 });
    expect(sent).toHaveLength(1);
  });
});
