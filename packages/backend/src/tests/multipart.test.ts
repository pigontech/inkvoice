// The multipart reader against what fetch and curl send.

import { describe, expect, test } from "bun:test";
import { readMultipart } from "../utils/multipart";

const text = (bytes: Uint8Array | undefined) => new TextDecoder().decode(bytes);

async function body(form: FormData): Promise<[Uint8Array, string]> {
  const req = new Request("http://localhost/", { method: "POST", body: form });
  const type = req.headers.get("content-type") as string;
  return [new Uint8Array(await req.arrayBuffer()), type];
}

describe("readMultipart", () => {
  test("files and fields, with bytes that look like a boundary", async () => {
    const data = new Uint8Array([0, 13, 10, 45, 45, 13, 10, 13, 10, 255, 45, 45, 0]);
    const form = new FormData();
    form.append("backup", new File([data], "yedek (1).zip", { type: "application/zip" }));
    form.append("company_id", "7");
    form.append("empty", "");
    const parts = readMultipart(...(await body(form)))!;
    expect([...parts.keys()]).toEqual(["backup", "company_id", "empty"]);
    expect(parts.get("backup")!.bytes).toEqual(data);
    expect(parts.get("backup")!.fileName).toBe("yedek (1).zip");
    expect(text(parts.get("company_id")!.bytes)).toBe("7");
    expect(parts.get("company_id")!.fileName).toBeNull();
    expect(parts.get("empty")!.bytes.length).toBe(0);
  });

  test("the file is a view into the body, not a copy", async () => {
    const form = new FormData();
    form.append("backup", new File(["abc"], "a.zip"));
    const [bytes, type] = await body(form);
    expect(readMultipart(bytes, type)!.get("backup")!.bytes.buffer).toBe(bytes.buffer);
  });

  test("a quoted boundary", () => {
    const raw = '--a b\r\nContent-Disposition: form-data; name="x"\r\n\r\n1\r\n--a b--\r\n';
    const parts = readMultipart(
      new TextEncoder().encode(raw),
      'multipart/form-data; charset=utf-8; boundary="a b"',
    );
    expect(text(parts?.get("x")?.bytes)).toBe("1");
  });

  test("anything else is not a form", () => {
    const enc = new TextEncoder();
    expect(readMultipart(enc.encode("{}"), "application/json")).toBeNull();
    expect(readMultipart(enc.encode("{}"), undefined)).toBeNull();
    expect(readMultipart(enc.encode("{}"), "multipart/form-data; boundary=x")).toBeNull();
    // Cut off before its end.
    const cut = '--x\r\nContent-Disposition: form-data; name="a"; filename="b"\r\n\r\nhalf';
    expect(readMultipart(enc.encode(cut), "multipart/form-data; boundary=x")).toBeNull();
    expect(readMultipart(enc.encode("--x"), "multipart/form-data; boundary=x")).toBeNull();
  });
});
