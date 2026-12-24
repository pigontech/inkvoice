import crypto from "node:crypto";
import { getDb } from "../database/connection";
import type { PaginatedResponse } from "../types/common";

export interface ActivityEntry {
  id: string;
  user_id: string | null;
  user_name: string | null;
  action: string;
  resource_type: string;
  resource_id: string | null;
  metadata: string | null;
  created_at: string;
}

/** Notes what somebody did. Gives the id of the entry. */
export function logActivity(entry: {
  user_id?: string | null;
  user_name?: string | null;
  action: string;
  resource_type: string;
  resource_id?: string | null;
  metadata?: Record<string, unknown>;
}): string | null {
  try {
    const db = getDb();
    const id = crypto.randomBytes(16).toString("hex");
    db.run(
      "INSERT INTO activity_log (id, user_id, user_name, action, resource_type, resource_id, metadata) VALUES (?, ?, ?, ?, ?, ?, ?)",
      [
        id,
        entry.user_id || null,
        entry.user_name || null,
        entry.action,
        entry.resource_type,
        entry.resource_id || null,
        entry.metadata ? JSON.stringify(entry.metadata) : null,
      ],
    );
    return id;
  } catch {
    // Fire-and-forget: don't let logging failures break the main operation
    return null;
  }
}

/** Adds what became known after an entry was made, such as an email that failed. */
export function addToActivity(id: string | null, metadata: Record<string, unknown>): void {
  if (!id) return;
  getDb().run(
    "UPDATE activity_log SET metadata = json_patch(COALESCE(metadata, '{}'), ?) WHERE id = ?",
    [JSON.stringify(metadata), id],
  );
}

/**
 * An edit of a document. The form saves a draft a moment after every change, so
 * one person's edits in a row are one entry, at the time of the latest. Whoever
 * works in another person's account under a name of their own is not that person.
 */
export function logEdit(entry: {
  user_id?: string | null;
  user_name?: string | null;
  resource_type: string;
  resource_id: string;
  metadata?: Record<string, unknown>;
}): void {
  try {
    const db = getDb();
    const latest = db
      .query(
        `SELECT id, user_id, user_name, action, created_at > datetime('now', '-1 hour') AS recent
         FROM activity_log WHERE resource_type = ? AND resource_id = ?
         ORDER BY created_at DESC, rowid DESC LIMIT 1`,
      )
      .get(entry.resource_type, entry.resource_id) as {
      id: string;
      user_id: string | null;
      user_name: string | null;
      action: string;
      recent: number;
    } | null;
    const samePerson = latest?.user_id === entry.user_id && latest?.user_name === entry.user_name;
    if (latest?.recent && latest.action === "updated" && samePerson) {
      db.run("DELETE FROM activity_log WHERE id = ?", [latest.id]);
    }
  } catch {
    // As in logActivity: the edit itself is saved.
  }
  logActivity({ ...entry, action: "updated" });
}

export function listActivity(params: {
  user_id?: string;
  resource_type?: string;
  /** One action, or several separated by commas. */
  action?: string;
  date_from?: string;
  date_to?: string;
  /** Only these resource types are returned. Omit for no restriction. */
  resource_types?: string[];
  page: number;
  limit: number;
}): PaginatedResponse<ActivityEntry> {
  const db = getDb();
  const conditions: string[] = [];
  const queryParams: string[] = [];

  if (params.resource_types) {
    if (params.resource_types.length === 0) {
      return { items: [], total: 0, page: params.page, limit: params.limit, totalPages: 0 };
    }
    conditions.push(`resource_type IN (${params.resource_types.map(() => "?").join(", ")})`);
    queryParams.push(...params.resource_types);
  }

  if (params.user_id) {
    conditions.push("user_id = ?");
    queryParams.push(params.user_id);
  }
  if (params.resource_type) {
    conditions.push("resource_type = ?");
    queryParams.push(params.resource_type);
  }
  const actions = (params.action ?? "").split(",").filter(Boolean);
  if (actions.length) {
    conditions.push(`action IN (${actions.map(() => "?").join(", ")})`);
    queryParams.push(...actions);
  }
  if (params.date_from) {
    conditions.push("created_at >= ?");
    queryParams.push(params.date_from);
  }
  if (params.date_to) {
    conditions.push("created_at <= ?");
    queryParams.push(`${params.date_to}T23:59:59`);
  }

  const where = conditions.length ? `WHERE ${conditions.join(" AND ")}` : "";
  const offset = (params.page - 1) * params.limit;

  const countRow = db
    .query(`SELECT COUNT(*) as count FROM activity_log ${where}`)
    .get(...queryParams) as { count: number };

  const items = db
    .query(`SELECT * FROM activity_log ${where} ORDER BY created_at DESC LIMIT ? OFFSET ?`)
    .all(...queryParams, params.limit, offset) as ActivityEntry[];

  return {
    items,
    total: countRow.count,
    page: params.page,
    limit: params.limit,
    totalPages: Math.ceil(countRow.count / params.limit),
  };
}

export function getResourceActivity(resourceType: string, resourceId: string): ActivityEntry[] {
  const db = getDb();
  return db
    .query(
      "SELECT * FROM activity_log WHERE resource_type = ? AND resource_id = ? ORDER BY created_at DESC",
    )
    .all(resourceType, resourceId) as ActivityEntry[];
}
