import crypto from "node:crypto";
import { getDb } from "../database/connection";
import { HttpError } from "../utils/http-error";
import {
  cleanFileName,
  MAX_UPLOAD_BYTES,
  sniffUploadType,
  UPLOAD_EXTENSIONS,
  type UploadContentType,
} from "../utils/uploaded-file";

// Files on an invoice: a timesheet, a delivery note, a receipt. The ones for
// the customer go out with the invoice email and can be downloaded from the
// public page and the portal; the others never leave the workspace.

export const MAX_FILES_PER_INVOICE = 10;

/**
 * What the files of one invoice may weigh together, so that its email arrives:
 * mail servers take 20 MB and more, and an attachment grows by about 37% on
 * the way. That leaves room for the invoice itself.
 */
export const MAX_BYTES_PER_INVOICE = 12 * 1024 * 1024;

/** A file as the customer sees it. */
export interface CustomerFile {
  id: string;
  file_name: string;
  content_type: UploadContentType;
  size: number;
}

export interface InvoiceAttachment extends CustomerFile {
  /** Off, the file is internal: no email, public page or portal has it. */
  for_customer: boolean;
  /** Who added it, by their user name. */
  created_by: string | null;
  created_at: string;
}

export type AttachmentContent = CustomerFile & { content: Uint8Array<ArrayBuffer> };

const FROM_ATTACHMENTS = `FROM document_attachments a JOIN stored_files f ON f.sha256 = a.file_sha256
  WHERE a.document_type = 'invoice' AND a.document_id = ?`;
const IN_ORDER = "ORDER BY a.created_at, a.rowid";

export function listAttachments(invoiceId: string): InvoiceAttachment[] {
  const rows = getDb()
    .query(
      `SELECT a.id, a.file_name, f.content_type, f.size, a.for_customer, a.created_by, a.created_at
       ${FROM_ATTACHMENTS} ${IN_ORDER}`,
    )
    .all(invoiceId) as Array<Omit<InvoiceAttachment, "for_customer"> & { for_customer: number }>;
  return rows.map((row) => ({ ...row, for_customer: row.for_customer === 1 }));
}

/** The files the customer may have, with nothing about who added them. */
export function listCustomerFiles(invoiceId: string): CustomerFile[] {
  return getDb()
    .query(
      `SELECT a.id, a.file_name, f.content_type, f.size
       ${FROM_ATTACHMENTS} AND a.for_customer = 1 ${IN_ORDER}`,
    )
    .all(invoiceId) as CustomerFile[];
}

/** One file of this invoice with its bytes; null for another invoice's, or an internal one the customer asks for. */
export function getAttachmentContent(
  invoiceId: string,
  attachmentId: string,
  { forCustomer = false } = {},
): AttachmentContent | null {
  const row = getDb()
    .query(
      `SELECT a.id, a.file_name, f.content_type, f.size, f.content
       ${FROM_ATTACHMENTS} AND a.id = ? ${forCustomer ? "AND a.for_customer = 1" : ""}`,
    )
    .get(invoiceId, attachmentId) as AttachmentContent | null;
  return row && { ...row, content: new Uint8Array(row.content) };
}

/**
 * The name a file is kept under. Everything a recipient's computer goes by is
 * in it, so it always ends as its type does, on a page or in an email it is
 * one line, and no direction mark can turn the ending around.
 */
function attachmentFileName(name: string | undefined, type: UploadContentType): string {
  const clean = cleanFileName(
    name?.replace(/[\p{Cc}\p{Zl}\p{Zp}\u202a-\u202e\u2066-\u2069]/gu, ""),
  );
  const extensions = UPLOAD_EXTENSIONS[type];
  const ending = clean.match(/\.([^.]+)$/)?.[1] ?? "";
  const known = extensions.includes(ending.toLowerCase());
  const stem = known ? clean.slice(0, -ending.length - 1) : clean;
  const short = Array.from(stem).slice(0, 190).join("").trim();
  return `${short || "file"}.${known ? ending : extensions[0]}`;
}

/** Refuses more files than an invoice can have, given what each of them weighs. */
function requireRoom(sizes: number[]): void {
  if (sizes.length > MAX_FILES_PER_INVOICE) {
    throw new HttpError(
      400,
      `An invoice can have ${MAX_FILES_PER_INVOICE} files`,
      undefined,
      "TOO_MANY_FILES",
    );
  }
  if (sizes.reduce((sum, size) => sum + size, 0) > MAX_BYTES_PER_INVOICE) {
    throw new HttpError(
      413,
      "The files of an invoice can be 12 MB together",
      undefined,
      "FILES_TOO_LARGE",
    );
  }
}

function requireInvoice(invoiceId: string): void {
  const found = getDb()
    .query("SELECT 1 FROM invoices WHERE id = ? AND deleted_at IS NULL")
    .get(invoiceId);
  if (!found) throw new HttpError(404, "Invoice not found");
}

function requireAttachment(invoiceId: string, attachmentId: string): InvoiceAttachment {
  requireInvoice(invoiceId);
  const attachment = listAttachments(invoiceId).find((a) => a.id === attachmentId);
  if (!attachment) throw new HttpError(404, "File not found", undefined, "ATTACHMENT_NOT_FOUND");
  return attachment;
}

/** Adds a file to an invoice in any status. The type is read from its bytes, never from the client's claim. */
export function addAttachment(
  invoiceId: string,
  file: { name?: string; bytes: Uint8Array },
  opts: { forCustomer: boolean; createdBy?: string | null },
): InvoiceAttachment {
  requireInvoice(invoiceId);
  const size = file.bytes.length;
  if (size === 0) throw new HttpError(400, "File is empty", undefined, "VALIDATION_FAILED");
  if (size > MAX_UPLOAD_BYTES) throw fileTooLarge();
  const type = sniffUploadType(file.bytes);
  if (!type) {
    throw new HttpError(
      400,
      "Unsupported file type. Allowed: JPEG, PNG, HEIC, PDF",
      undefined,
      "FILE_TYPE_NOT_ALLOWED",
    );
  }

  const db = getDb();
  const sha256 = crypto.createHash("sha256").update(file.bytes).digest("hex");
  const id = crypto.randomBytes(16).toString("hex");
  db.transaction(() => {
    requireRoom([...listAttachments(invoiceId).map((other) => other.size), size]);
    db.run(
      "INSERT OR IGNORE INTO stored_files (sha256, content_type, size, content) VALUES (?, ?, ?, ?)",
      [sha256, type, size, file.bytes],
    );
    db.run(
      `INSERT INTO document_attachments
         (id, document_type, document_id, file_sha256, file_name, for_customer, created_by)
       VALUES (?, 'invoice', ?, ?, ?, ?, ?)`,
      [
        id,
        invoiceId,
        sha256,
        attachmentFileName(file.name, type),
        opts.forCustomer ? 1 : 0,
        opts.createdBy ?? null,
      ],
    );
  })();
  return requireAttachment(invoiceId, id);
}

export function fileTooLarge(): HttpError {
  return new HttpError(413, "A file can be 10 MB", undefined, "FILE_TOO_LARGE");
}

/** Renames a file, or says whether the customer may have it. */
export function updateAttachment(
  invoiceId: string,
  attachmentId: string,
  change: { file_name?: string; for_customer?: boolean },
): InvoiceAttachment {
  const attachment = requireAttachment(invoiceId, attachmentId);
  // A slash somebody types is part of the name ("12/2026"), not of a path.
  const name =
    change.file_name === undefined
      ? attachment.file_name
      : attachmentFileName(change.file_name.replace(/[\\/]/g, "-"), attachment.content_type);
  getDb().run("UPDATE document_attachments SET file_name = ?, for_customer = ? WHERE id = ?", [
    name,
    (change.for_customer ?? attachment.for_customer) ? 1 : 0,
    attachmentId,
  ]);
  return requireAttachment(invoiceId, attachmentId);
}

export function deleteAttachment(invoiceId: string, attachmentId: string): InvoiceAttachment {
  const attachment = requireAttachment(invoiceId, attachmentId);
  removeAttachmentRows("id = ?", attachmentId);
  return attachment;
}

/** Lets go of every file of an invoice that is deleted for good. */
export function removeInvoiceAttachments(invoiceId: string): void {
  removeAttachmentRows("document_type = 'invoice' AND document_id = ?", invoiceId);
}

/** Deletes the rows, and with the last row that uses them the bytes. */
function removeAttachmentRows(where: string, value: string): void {
  const db = getDb();
  db.transaction(() => {
    const removed = db
      .query(`DELETE FROM document_attachments WHERE ${where} RETURNING file_sha256`)
      .all(value) as { file_sha256: string }[];
    for (const { file_sha256 } of removed) {
      db.run(
        `DELETE FROM stored_files WHERE sha256 = ?1
           AND NOT EXISTS (SELECT 1 FROM document_attachments WHERE file_sha256 = ?1)`,
        [file_sha256],
      );
    }
  })();
}

/** Gives an invoice the files of the one it repeats, internal ones included. The bytes are not stored again. */
export function copyAttachments(fromInvoiceId: string, toInvoiceId: string): void {
  getDb().run(
    `INSERT INTO document_attachments
       (document_type, document_id, file_sha256, file_name, for_customer, created_by, created_at)
     SELECT document_type, ?, file_sha256, file_name, for_customer, created_by, created_at
     FROM document_attachments WHERE document_type = 'invoice' AND document_id = ?
     ORDER BY created_at, rowid`,
    [toInvoiceId, fromInvoiceId],
  );
}

/**
 * Gives a merged invoice the files of its drafts. A file on several of them
 * comes once, for the customer when it was on any.
 */
export function mergeAttachments(fromInvoiceIds: string[], toInvoiceId: string): void {
  const db = getDb();
  type Row = { file_sha256: string; for_customer: number; size: number } & Record<string, string>;
  const files = new Map<string, Row>();
  for (const id of fromInvoiceIds) {
    const rows = db
      .query(
        `SELECT a.file_sha256, a.file_name, a.for_customer, a.created_by, a.created_at, f.size
         ${FROM_ATTACHMENTS} ${IN_ORDER}`,
      )
      .all(id) as Row[];
    for (const row of rows) {
      const known = files.get(row.file_sha256);
      if (!known) files.set(row.file_sha256, row);
      else if (row.for_customer) known.for_customer = 1;
    }
  }
  requireRoom([...files.values()].map((file) => file.size));
  for (const file of files.values()) {
    db.run(
      `INSERT INTO document_attachments
         (document_type, document_id, file_sha256, file_name, for_customer, created_by, created_at)
       VALUES ('invoice', ?, ?, ?, ?, ?, ?)`,
      [
        toInvoiceId,
        file.file_sha256,
        file.file_name,
        file.for_customer,
        file.created_by,
        file.created_at,
      ],
    );
  }
}
