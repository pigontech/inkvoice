// Files on an invoice: what may be stored, who gets it, and that the bytes
// are kept once and go with the last invoice that has them.

import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { unlinkSync } from "node:fs";
import type { Hono } from "hono";
import { createApp } from "../app";
import { closeDatabase, getDb, initDatabase } from "../database/connection";
import { runMigrations } from "../database/migrations";
import { seed } from "../database/seed";
import { listActivity } from "../services/activity.service";
import { createCustomer, enableCustomerPortal } from "../services/customer.service";
import { type OutgoingEmail, setFallbackMailSender } from "../services/email.service";
import {
  createConsolidated,
  createCreditNote,
  createInvoice,
  deleteInvoice,
  duplicateInvoice,
  finaliseForSending,
  getInvoice,
  markPaid,
  permanentlyDeleteInvoice,
  restoreInvoice,
  unpublishInvoice,
  voidInvoice,
} from "../services/invoice.service";
import {
  addAttachment,
  type CustomerFile,
  type InvoiceAttachment,
  listAttachments,
} from "../services/invoice-attachment.service";
import {
  createRecurring,
  generateInvoice,
  listRecurring,
  updateRecurring,
} from "../services/recurring.service";
import { updateSettings } from "../services/settings.service";
import { resetEnvCache } from "../utils/env";
import { signToken } from "../utils/jwt";

const TEST_DB = "./data/test-invoice-attachments.db";
const MB = 1024 * 1024;
const FAKE_PDF = new TextEncoder().encode("%PDF-1.7\n% printed\n%%EOF\n");
const previousSmtpHost = process.env.SMTP_HOST;
let app: Hono;
let admin: string;
let customerId: string;
let renderer: ReturnType<typeof Bun.serve>;
let sent: OutgoingEmail[] = [];
let next = 0;

function removeDb() {
  for (const suffix of ["", "-wal", "-shm"]) {
    try {
      unlinkSync(TEST_DB + suffix);
    } catch {}
  }
}

function useRenderer(on: boolean) {
  if (on) process.env.PDF_RENDERER_URL = `http://127.0.0.1:${renderer.port}`;
  else delete process.env.PDF_RENDERER_URL;
  resetEnvCache();
}

beforeAll(async () => {
  renderer = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    fetch: () => new Response(FAKE_PDF, { headers: { "Content-Type": "application/pdf" } }),
  });
  process.env.DATABASE_PATH = TEST_DB;
  process.env.ADMIN_USER = "admin";
  process.env.ADMIN_PASS = "invoicefilestestpass";
  process.env.JWT_SECRET = "test-secret-key-that-is-at-least-32-chars-long";
  process.env.RATE_LIMIT_ENABLED = "false";
  delete process.env.SMTP_HOST;
  resetEnvCache();
  removeDb();
  initDatabase();
  runMigrations();
  await seed();
  app = createApp();
  const { id } = getDb().query("SELECT id FROM users WHERE username = 'admin'").get() as {
    id: string;
  };
  admin = await signToken({ sub: id, username: "admin", is_admin: true });
  customerId = createCustomer({ name: "Ada Ltd", email: "ada@client.example" }).id;
  setFallbackMailSender({
    isAvailable: async () => true,
    send: async (message) => {
      sent.push(message);
      return { success: true };
    },
  });
});

beforeEach(() => {
  sent = [];
});

afterEach(() => useRenderer(false));

afterAll(() => {
  renderer.stop(true);
  setFallbackMailSender(null);
  closeDatabase();
  removeDb();
  if (previousSmtpHost === undefined) delete process.env.SMTP_HOST;
  else process.env.SMTP_HOST = previousSmtpHost;
  useRenderer(false);
});

/** A PDF nobody uploaded before, `size` bytes long. */
function pdf(size = 40): Uint8Array<ArrayBuffer> {
  const bytes = new Uint8Array(size);
  bytes.set(new TextEncoder().encode(`%PDF-1.4 ${++next}`));
  return bytes;
}

const line = { description: "Work", quantity: 1, unit_price: 100 };

const newInvoice = (customer = customerId) =>
  createInvoice({
    customer_id: customer,
    issue_date: "2026-12-01",
    currency: "EUR",
    items: [line],
  }).id;

/** An invoice the customer can open, and its share token. */
function publicInvoice(customer = customerId) {
  const invoice = finaliseForSending(newInvoice(customer))!;
  return { id: invoice.id, token: invoice.share_token! };
}

function call(method: string, path: string, body?: unknown, token: string | null = admin) {
  const form = body instanceof FormData;
  return app.request(`http://localhost/api/v1${path}`, {
    method,
    headers: {
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...(form || body === undefined ? {} : { "Content-Type": "application/json" }),
    },
    body: form ? body : body === undefined ? undefined : JSON.stringify(body),
  });
}

const json = async (res: Response) => (await res.json()) as any;

function upload(
  invoiceId: string,
  bytes: Uint8Array<ArrayBuffer>,
  name: string,
  { forCustomer, token = admin }: { forCustomer?: string; token?: string } = {},
) {
  const form = new FormData();
  form.append("file", new File([bytes], name, { type: "application/pdf" }));
  if (forCustomer !== undefined) form.append("for_customer", forCustomer);
  return call("POST", `/invoices/${invoiceId}/attachments`, form, token);
}

const add = (invoiceId: string, name: string, forCustomer = true, bytes = pdf()) =>
  addAttachment(invoiceId, { name, bytes }, { forCustomer, createdBy: "admin" });

const names = (files: { file_name: string }[]) => files.map((file) => file.file_name);
const mailed = (email: OutgoingEmail) => (email.attachments ?? []).map((a) => a.filename);
const storedFiles = () =>
  (getDb().query("SELECT COUNT(*) AS n FROM stored_files").get() as { n: number }).n;
const rowsOf = (id: string) =>
  (
    getDb()
      .query("SELECT COUNT(*) AS n FROM document_attachments WHERE document_id = ?")
      .get(id) as {
      n: number;
    }
  ).n;

describe("adding a file", () => {
  test("says what it is, who added it, and that the customer gets it unless told otherwise", async () => {
    const id = newInvoice();
    const res = await upload(id, pdf(1234), "Timesheet.pdf");
    expect(res.status).toBe(201);
    const file = (await json(res)).data as InvoiceAttachment;
    expect(file).toEqual({
      id: expect.stringMatching(/^[0-9a-f]{32}$/),
      file_name: "Timesheet.pdf",
      content_type: "application/pdf",
      size: 1234,
      for_customer: true,
      created_by: "admin",
      created_at: expect.any(String),
    });
    await upload(id, pdf(), "Costs.pdf", { forCustomer: "false" });
    const list = (await json(await call("GET", `/invoices/${id}/attachments`))).data;
    expect(list.map((f: InvoiceAttachment) => [f.file_name, f.for_customer])).toEqual([
      ["Timesheet.pdf", true],
      ["Costs.pdf", false],
    ]);
    // It decides who gets the file, so nothing unclear passes.
    expect((await upload(id, pdf(), "Unclear.pdf", { forCustomer: "no" })).status).toBe(400);
    expect(rowsOf(id)).toBe(2);
  });

  test("goes by the bytes: a renamed web page or drawing is refused", async () => {
    const id = newInvoice();
    for (const page of [
      "<html><script>alert(1)</script></html>",
      '<svg xmlns="http://www.w3.org/2000/svg" onload="alert(1)"/>',
    ]) {
      const res = await upload(id, new TextEncoder().encode(page), "photo.pdf");
      expect(res.status).toBe(400);
      expect((await json(res)).code).toBe("FILE_TYPE_NOT_ALLOWED");
    }
    expect((await upload(id, new Uint8Array(0), "empty.pdf")).status).toBe(400);
    expect((await call("POST", `/invoices/${id}/attachments`, new FormData())).status).toBe(400);
    expect(rowsOf(id)).toBe(0);
  });

  test("a name is one plain line that ends as the file's type does", () => {
    const id = newInvoice();
    const named = (name: string) => {
      const file = add(id, name);
      getDb().run("DELETE FROM document_attachments WHERE id = ?", [file.id]);
      return file.file_name;
    };
    expect(named("../../etc/passwd")).toBe("passwd.pdf");
    expect(named("C:\\Users\\ada\\Scan 1.PDF")).toBe("Scan 1.PDF");
    expect(named('a"b\r\nBcc: x@else.example\u2028.pdf')).toBe("abBcc: x@else.example.pdf");
    expect(named("page.html")).toBe("page.html.pdf");
    expect(named("Report v1.2")).toBe("Report v1.2.pdf");
    // A mark that turns the text around would show "page-fdp.html" as "page-lmth.pdf".
    expect(named("page-\u202efdp.html")).toBe("page-fdp.html.pdf");
    expect(named("请求书 Ağustos çalışması.pdf")).toBe("请求书 Ağustos çalışması.pdf");
    expect(named("")).toBe("file.pdf");
    expect(named(".pdf")).toBe("file.pdf");
    expect(named(`${"😀".repeat(300)}.pdf`)).toBe(`${"😀".repeat(190)}.pdf`);
  });

  test("ten files and 12 MB fit, one file or one byte more doesn't", async () => {
    const id = newInvoice();
    for (let i = 1; i <= 10; i++) expect((await upload(id, pdf(), `${i}.pdf`)).status).toBe(201);
    const eleventh = await upload(id, pdf(), "11.pdf");
    expect(eleventh.status).toBe(400);
    expect((await json(eleventh)).code).toBe("TOO_MANY_FILES");

    const heavy = newInvoice();
    const over = await upload(heavy, pdf(10 * MB + 1), "over.pdf");
    expect(over.status).toBe(413);
    expect((await json(over)).code).toBe("FILE_TOO_LARGE");
    expect((await upload(heavy, pdf(10 * MB), "ten.pdf")).status).toBe(201);
    // An internal file counts too: a click on its switch must not break the limit.
    const internal = await upload(heavy, pdf(2 * MB + 1), "two.pdf", { forCustomer: "0" });
    expect(internal.status).toBe(413);
    expect((await json(internal)).code).toBe("FILES_TOO_LARGE");
    expect((await upload(heavy, pdf(2 * MB), "two.pdf")).status).toBe(201);
    expect((await upload(heavy, pdf(), "tiny.pdf")).status).toBe(413);
  });

  test("works in every status and on a credit note; in the trash the files can only be read", async () => {
    const { id } = publicInvoice();
    const credit = createCreditNote(id, {});
    if (!credit.success) throw new Error("no credit note");
    markPaid(id);
    expect(getInvoice(id)!.status).toBe("paid");
    const voided = publicInvoice().id;
    voidInvoice(voided);
    for (const target of [id, voided, credit.data!.id]) {
      expect((await upload(target, pdf(), "a.pdf")).status).toBe(201);
    }
    const trashed = newInvoice();
    const file = add(trashed, "a.pdf");
    deleteInvoice(trashed);
    const path = `/invoices/${trashed}/attachments`;
    expect((await upload(trashed, pdf(), "b.pdf")).status).toBe(409);
    expect((await call("GET", path)).status).toBe(200);
    expect((await call("GET", `${path}/${file.id}`)).status).toBe(200);
    expect((await call("PATCH", `${path}/${file.id}`, { for_customer: false })).status).toBe(409);
    expect((await call("DELETE", `${path}/${file.id}`)).status).toBe(409);
  });
});

test("in the demo nobody adds a file, and the ones that are there still open", async () => {
  const { id, token } = publicInvoice();
  add(id, "Timesheet.pdf");
  process.env.DEMO_MODE = "true";
  resetEnvCache();
  try {
    const res = await upload(id, pdf(), "mine.pdf");
    expect(res.status).toBe(403);
    expect(await json(res)).toMatchObject({ success: false, code: "DEMO_UPLOADS_OFF" });
    expect(names(listAttachments(id))).toEqual(["Timesheet.pdf"]);
    const { data } = await json(
      await call("GET", `/public/invoices/${token}/attachments`, undefined, null),
    );
    expect(names(data)).toEqual(["Timesheet.pdf"]);
  } finally {
    delete process.env.DEMO_MODE;
    resetEnvCache();
  }
  expect((await upload(id, pdf(), "mine.pdf")).status).toBe(201);
});

describe("a file on the invoice", () => {
  test("opens in the browser or is saved, as a receipt is", async () => {
    const id = newInvoice();
    const bytes = pdf(500);
    const file = add(id, "Çizim.pdf", false, bytes);
    const shown = await call("GET", `/invoices/${id}/attachments/${file.id}`);
    expect(shown.status).toBe(200);
    expect(shown.headers.get("content-type")).toBe("application/pdf");
    expect(shown.headers.get("content-disposition")).toStartWith("inline;");
    expect(shown.headers.get("content-security-policy")).toBe("default-src 'none'");
    expect(new Uint8Array(await shown.arrayBuffer())).toEqual(bytes);
    const saved = await call("GET", `/invoices/${id}/attachments/${file.id}?download=1`);
    expect(saved.headers.get("content-disposition")).toBe(
      "attachment; filename=\"_izim.pdf\"; filename*=UTF-8''%C3%87izim.pdf",
    );
    expect((await call("GET", `/invoices/${newInvoice()}/attachments/${file.id}`)).status).toBe(
      404,
    );
  });

  test("can be renamed, switched and removed, and the activity log says so", async () => {
    const id = newInvoice();
    const file = add(id, "scan.pdf");
    const path = `/invoices/${id}/attachments/${file.id}`;
    const renamed = await json(await call("PATCH", path, { file_name: "Delivery note 12/2026" }));
    expect(renamed.data).toMatchObject({
      file_name: "Delivery note 12-2026.pdf",
      for_customer: true,
    });
    const switched = await json(await call("PATCH", path, { for_customer: false }));
    expect(switched.data).toMatchObject({
      file_name: "Delivery note 12-2026.pdf",
      for_customer: false,
    });
    expect((await call("PATCH", path, { file_name: "  " })).status).toBe(400);
    expect((await call("PATCH", path, { for_customer: "no" })).status).toBe(400);
    expect((await call("DELETE", path)).status).toBe(200);
    const gone = await call("DELETE", path);
    expect(gone.status).toBe(404);
    expect((await json(gone)).code).toBe("ATTACHMENT_NOT_FOUND");

    await upload(id, pdf(), "other.pdf");
    const log = listActivity({ resource_type: "invoice", page: 1, limit: 50 }).items.filter(
      (entry) => entry.resource_id === id,
    );
    expect(log.map((entry) => entry.action).sort()).toEqual([
      "file_added",
      "file_changed",
      "file_changed",
      "file_removed",
    ]);
    expect(JSON.parse(log.find((entry) => entry.action === "file_added")!.metadata!)).toEqual({
      invoice_number: getInvoice(id)!.invoice_number,
      file: "other.pdf",
      for_customer: true,
    });
  });

  test("a role that only reads invoices can open it, one without invoices can't", async () => {
    getDb().run(
      `INSERT INTO users (id, username, password_hash, is_admin, is_active, role) VALUES
         ('reader', 'reader', 'x', 0, 1, 'ExternalAccountant'), ('nobody', 'nobody', 'x', 0, 1, NULL)`,
    );
    const reader = await signToken({ sub: "reader", username: "reader", is_admin: false });
    const nobody = await signToken({ sub: "nobody", username: "nobody", is_admin: false });
    const id = newInvoice();
    const file = add(id, "a.pdf");
    const path = `/invoices/${id}/attachments`;
    const statuses = async (token: string | null) => [
      (await call("GET", path, undefined, token)).status,
      (await call("GET", `${path}/${file.id}`, undefined, token)).status,
      (await call("PATCH", `${path}/${file.id}`, { for_customer: false }, token)).status,
      (await call("DELETE", `${path}/${file.id}`, undefined, token)).status,
    ];
    expect(await statuses(reader)).toEqual([200, 200, 403, 403]);
    expect((await upload(id, pdf(), "b.pdf", { token: reader })).status).toBe(403);
    expect(await statuses(nobody)).toEqual([403, 403, 403, 403]);
    expect(await statuses(null)).toEqual([401, 401, 401, 401]);
    expect(names(listAttachments(id))).toEqual(["a.pdf"]);
  });
});

describe("the bytes", () => {
  test("are stored once and go with the last file that uses them", async () => {
    const before = storedFiles();
    const bytes = pdf();
    const [first, second] = [newInvoice(), newInvoice()];
    const twice = [add(first, "a.pdf", true, bytes), add(first, "a.pdf", true, bytes)];
    add(second, "b.pdf", true, bytes);
    expect(rowsOf(first)).toBe(2);
    expect(storedFiles()).toBe(before + 1);
    for (const { id } of twice) await call("DELETE", `/invoices/${first}/attachments/${id}`);
    expect(rowsOf(first)).toBe(0);
    expect(storedFiles()).toBe(before + 1);

    // The trash keeps them, since an invoice can come back from it.
    deleteInvoice(second);
    expect(storedFiles()).toBe(before + 1);
    restoreInvoice(second);
    expect(names(listAttachments(second))).toEqual(["b.pdf"]);
    deleteInvoice(second);
    expect(permanentlyDeleteInvoice(second).success).toBe(true);
    expect(rowsOf(second)).toBe(0);
    expect(storedFiles()).toBe(before);
  });

  test("three runs of a recurring invoice carry its files without storing them again", async () => {
    const before = storedFiles();
    const template = newInvoice();
    add(template, "Timesheet.pdf");
    add(template, "Costs.pdf", false);
    const profile = createRecurring({
      customer_id: customerId,
      template_invoice_id: template,
      frequency: "monthly",
      next_run_date: "2026-10-01",
    });
    const runs: string[] = [];
    for (let i = 0; i < 3; i++) runs.push((await generateInvoice(profile.id))!);
    expect(storedFiles()).toBe(before + 2);
    const kept = (id: string) => listAttachments(id).map(({ id: _id, ...file }) => file);
    for (const run of runs) expect(kept(run)).toEqual(kept(template));

    getDb().run("DELETE FROM recurring_invoices WHERE id = ?", [profile.id]);
    for (const [i, id] of [template, ...runs].entries()) {
      expect(storedFiles()).toBe(before + 2);
      expect(names(listAttachments(runs[2]))).toEqual(["Timesheet.pdf", "Costs.pdf"]);
      deleteInvoice(id);
      expect(permanentlyDeleteInvoice(id).success).toBe(true);
      expect(storedFiles()).toBe(i === 3 ? before : before + 2);
    }
  });

  test("the list says while a schedule repeats the invoice, and the schedule names what the customer gets", async () => {
    const [template, other] = [newInvoice(), newInvoice()];
    add(template, "Timesheet.pdf");
    add(template, "Costs.pdf", false);
    add(template, 'Terms "A".pdf');
    const repeats = async (id: string) =>
      (await json(await call("GET", `/invoices/${id}/attachments`))).recurring;
    expect(await repeats(template)).toBe(false);

    const schedule = createRecurring({
      customer_id: customerId,
      template_invoice_id: template,
      frequency: "monthly",
      next_run_date: "2026-10-01",
    });
    expect(schedule.files).toEqual(["Timesheet.pdf", "Terms A.pdf"]);
    expect(await repeats(template)).toBe(true);
    // The invoices it makes are copies, nothing repeats them.
    expect(await repeats((await generateInvoice(schedule.id))!)).toBe(false);

    await call("POST", `/recurring-invoices/${schedule.id}/pause`);
    expect(await repeats(template)).toBe(true);
    updateRecurring(schedule.id, { template_invoice_id: other });
    expect([await repeats(template), await repeats(other)]).toEqual([false, true]);
    expect(listRecurring().find((r) => r.id === schedule.id)!.files).toEqual([]);

    // Deleting a schedule that has made invoices ends it.
    await call("DELETE", `/recurring-invoices/${schedule.id}`);
    expect(await repeats(other)).toBe(false);
  });

  test("a duplicate and a credit note start without files", () => {
    const { id } = publicInvoice();
    add(id, "a.pdf");
    expect(rowsOf(duplicateInvoice(id)!.id)).toBe(0);
    const credit = createCreditNote(id, {});
    expect(credit.success && rowsOf(credit.data!.id)).toBe(0);
  });

  test("a merged draft gets the files of its drafts, each once", () => {
    const [first, second] = [newInvoice(), newInvoice()];
    const sheet = pdf();
    add(first, "Timesheet.pdf", false, sheet);
    add(first, "Costs.pdf", false);
    add(second, "Same timesheet.pdf", true, sheet);
    const stored = storedFiles();
    const { id } = createConsolidated({ customer_id: customerId, invoice_ids: [first, second] });
    // The customer was to get the timesheet with one of the drafts.
    expect(listAttachments(id).map((f) => [f.file_name, f.for_customer])).toEqual([
      ["Timesheet.pdf", true],
      ["Costs.pdf", false],
    ]);
    expect(storedFiles()).toBe(stored);
  });

  test("drafts with more files than an invoice can have are not merged", async () => {
    const merging = async (files: number, size?: number) => {
      const invoice_ids = [newInvoice(), newInvoice()];
      for (const id of invoice_ids) {
        for (let i = 0; i < files; i++) add(id, `${i}.pdf`, true, pdf(size));
      }
      const before = getDb().query("SELECT COUNT(*) AS n FROM invoices").get();
      const res = await call("POST", "/invoices/consolidate", {
        customer_id: customerId,
        invoice_ids,
      });
      expect(getDb().query("SELECT COUNT(*) AS n FROM invoices").get()).toEqual(before);
      return [res.status, (await json(res)).code];
    };
    expect(await merging(6)).toEqual([400, "TOO_MANY_FILES"]);
    expect(await merging(1, 7 * MB)).toEqual([413, "FILES_TOO_LARGE"]);
  });
});

describe("the invoice email", () => {
  /** An invoice with two files for the customer, one of them named as its PDF is, and an internal one. */
  function withFiles() {
    const { id } = publicInvoice();
    const number = getInvoice(id)!.invoice_number;
    const sheet = add(id, "Timesheet.pdf");
    const clash = add(id, `${number.toLowerCase()}.pdf`);
    const internal = add(id, "Costs.pdf", false);
    return { id, number, sheet, clash, internal };
  }

  test("brings the PDF, the e-invoice and then every file for the customer, each with its own name", async () => {
    useRenderer(true);
    updateSettings({ einvoice_enabled: "true" });
    try {
      const { id, number } = withFiles();
      add(id, "Timesheet.pdf");
      const res = await call("POST", `/invoices/${id}/send`, { attach_pdf: true });
      expect(res.status).toBe(200);
      expect(mailed(sent[0])).toEqual([
        `${number}.pdf`,
        `${number}-zugferd.pdf`,
        "Timesheet.pdf",
        `${number.toLowerCase()} (2).pdf`,
        "Timesheet (2).pdf",
      ]);
    } finally {
      updateSettings({ einvoice_enabled: "false" });
    }
  });

  test("the draft lists what can go along, and the send takes what is chosen", async () => {
    const { id, number, sheet, clash } = withFiles();
    const draft = (await json(await call("POST", `/invoices/${id}/email-draft`))).data;
    expect(draft.files).toEqual([
      { id: sheet.id, name: "Timesheet.pdf", size: sheet.size },
      { id: clash.id, name: `${number.toLowerCase()}.pdf`, size: clash.size },
    ]);
    await call("POST", `/invoices/${id}/send`, {});
    await call("POST", `/invoices/${id}/send`, { attachment_ids: [sheet.id] });
    await call("POST", `/invoices/${id}/send`, { attachment_ids: [] });
    expect(sent.map(mailed)).toEqual([
      ["Timesheet.pdf", `${number.toLowerCase()}.pdf`],
      ["Timesheet.pdf"],
      [],
    ]);
    expect(Buffer.from(sent[1].attachments![0].content)).toHaveLength(sheet.size);

    // Without files the email is the one it always was.
    const { id: plain } = publicInvoice();
    await call("POST", `/invoices/${plain}/send`, {});
    add(plain, "Later.pdf");
    await call("POST", `/invoices/${plain}/send`, { attachment_ids: [] });
    expect(sent[4]).toEqual(sent[3]);
    expect(sent[3].attachments).toEqual([]);
  });

  test("an internal file or another invoice's is refused before a draft is sent", async () => {
    const id = newInvoice();
    const internal = add(id, "Costs.pdf", false);
    const foreign = add(newInvoice(), "Foreign.pdf");
    for (const attachment_ids of [[internal.id], [foreign.id], ["nope"]]) {
      const res = await call("POST", `/invoices/${id}/send`, { attachment_ids });
      expect(res.status).toBe(400);
      expect((await json(res)).code).toBe("ATTACHMENT_NOT_FOUND");
    }
    expect((await call("POST", `/invoices/${id}/send`, { attachment_ids: "all" })).status).toBe(
      400,
    );
    expect(getInvoice(id)!.status).toBe("draft");
    expect(sent).toHaveLength(0);
  });

  test("a recurring invoice's email brings the files of the invoice it repeats", async () => {
    const template = newInvoice();
    add(template, "Contract.pdf");
    add(template, "Costs.pdf", false);
    const profile = createRecurring({
      customer_id: customerId,
      template_invoice_id: template,
      frequency: "monthly",
      next_run_date: "2026-12-01",
      auto_send: true,
    });
    await generateInvoice(profile.id);
    expect(sent.map(mailed)).toEqual([["Contract.pdf"]]);
  });
});

describe("what the customer can open", () => {
  const download = (path: string) => call("GET", path, undefined, null);

  test("the public page has the files for the customer of this invoice, to save only", async () => {
    const { id, token } = publicInvoice();
    const bytes = pdf(300);
    const file = add(id, "Timesheet.pdf", true, bytes);
    const internal = add(id, "Costs.pdf", false);
    const other = publicInvoice();
    const foreign = add(other.id, "Foreign.pdf");

    const base = `/public/invoices/${token}/attachments`;
    const list = await json(await download(base));
    expect(list.data).toEqual([
      { id: file.id, file_name: "Timesheet.pdf", content_type: "application/pdf", size: 300 },
    ] satisfies CustomerFile[]);

    const res = await download(`${base}/${file.id}`);
    expect(res.status).toBe(200);
    expect(new Uint8Array(await res.arrayBuffer())).toEqual(bytes);
    expect(res.headers.get("content-disposition")).toStartWith("attachment;");
    expect(res.headers.get("x-content-type-options")).toBe("nosniff");
    expect(res.headers.get("cache-control")).toBe("private, no-store");
    expect(res.headers.get("content-security-policy")).toBe("default-src 'none'; sandbox");

    expect((await download(`${base}/${internal.id}`)).status).toBe(404);
    expect((await download(`${base}/${foreign.id}`)).status).toBe(404);
    expect((await download(`/public/invoices/${other.token}/attachments/${file.id}`)).status).toBe(
      404,
    );
    const invoice = await (await download(`/public/invoices/${token}`)).text();
    expect(invoice).not.toContain("Costs.pdf");
  });

  test("nothing of an invoice that is a draft, not published, voided or in the trash", async () => {
    const states: Array<(id: string) => unknown> = [unpublishInvoice, voidInvoice, deleteInvoice];
    for (const change of states) {
      const { id, token } = publicInvoice();
      const file = add(id, "a.pdf");
      const path = `/public/invoices/${token}/attachments`;
      expect((await download(`${path}/${file.id}`)).status).toBe(200);
      change(id);
      expect((await download(path)).status).toBe(404);
      expect((await download(`${path}/${file.id}`)).status).toBe(404);
    }
    // Opening the send dialog gives a draft its token, not a public page.
    const draft = newInvoice();
    const file = add(draft, "a.pdf");
    await call("POST", `/invoices/${draft}/email-draft`);
    const { share_token } = getInvoice(draft)!;
    expect(share_token).toBeTruthy();
    expect((await download(`/public/invoices/${share_token}/attachments/${file.id}`)).status).toBe(
      404,
    );
  });

  test("the portal gives the same files, to the customer they are for", async () => {
    const mine = createCustomer({ name: "Portal Ltd", email: "p@client.example" }).id;
    const { token } = enableCustomerPortal(mine)!;
    const open = publicInvoice(mine);
    const file = add(open.id, "Timesheet.pdf");
    const internal = add(open.id, "Costs.pdf", false);
    const hidden = publicInvoice(mine);
    const late = add(hidden.id, "Late.pdf");
    unpublishInvoice(hidden.id);
    const trashed = publicInvoice(mine);
    const binned = add(trashed.id, "Binned.pdf");
    deleteInvoice(trashed.id);
    const foreign = publicInvoice();
    const theirs = add(foreign.id, "Foreign.pdf");

    const portal = (await json(await download(`/public/portal/${token}`))).data;
    const files = Object.fromEntries(portal.invoices.map((i: any) => [i.id, i.files]));
    expect(files).toEqual({
      [open.id]: [
        {
          id: file.id,
          file_name: "Timesheet.pdf",
          content_type: "application/pdf",
          size: file.size,
        },
      ],
      [hidden.id]: [],
    });
    expect(portal.invoices[0]).not.toHaveProperty("is_published");

    const path = (invoice: string, id: string, by = token) =>
      `/public/portal/${by}/invoices/${invoice}/attachments/${id}`;
    const res = await download(path(open.id, file.id));
    expect(res.status).toBe(200);
    expect(res.headers.get("content-disposition")).toStartWith("attachment;");
    for (const refused of [
      path(open.id, internal.id),
      path(hidden.id, late.id),
      path(trashed.id, binned.id),
      path(foreign.id, theirs.id),
      path(open.id, theirs.id),
      path(open.id, file.id, "wrong-token"),
    ]) {
      expect((await download(refused)).status).toBe(404);
    }
  });

  test("downloads are limited per visitor", async () => {
    const { id, token } = publicInvoice();
    const file = add(id, "a.pdf");
    process.env.RATE_LIMIT_ENABLED = "true";
    resetEnvCache();
    try {
      const statuses: number[] = [];
      for (let i = 0; i < 21; i++) {
        statuses.push((await download(`/public/invoices/${token}/attachments/${file.id}`)).status);
      }
      expect(statuses.slice(0, 20).every((status) => status === 200)).toBe(true);
      expect(statuses[20]).toBe(429);
    } finally {
      process.env.RATE_LIMIT_ENABLED = "false";
      resetEnvCache();
    }
  });
});
