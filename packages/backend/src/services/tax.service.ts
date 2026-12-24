import crypto from "node:crypto";
import { getDb } from "../database/connection";
import type { TaxComponent, TaxDefinition, TaxDefinitionWithComponents } from "../types/settings";
import { HttpError } from "../utils/http-error";
import { combinedRate } from "../utils/tax-calculator";

/**
 * The VAT rate a document line is stored and totalled with. A new document
 * takes the rate of the line's tax definition, so it follows a changed rate;
 * an edit keeps the rate sent with the line ("line"). Either way a missing
 * value falls back to the other source.
 */
export function lineTaxRate(
  item: { tax_id?: string | null; tax_rate?: number | null },
  prefer: "definition" | "line",
): number {
  const sent = item.tax_rate ?? null;
  if (prefer === "line" && sent !== null) return sent;
  if (item.tax_id) {
    const def = getDb().query("SELECT rate FROM tax_definitions WHERE id = ?").get(item.tax_id) as {
      rate: number;
    } | null;
    if (def) return def.rate;
  }
  return sent ?? 0;
}

const COMPONENT_COLUMNS = `td.id, td.name, td.rate, COALESCE(td.category_code, 'S') AS category_code`;

/** The taxes a combined tax is made of, in order; empty for any other tax. */
export function getTaxComponents(groupId: string): TaxComponent[] {
  return getDb()
    .query(
      `SELECT ${COMPONENT_COLUMNS} FROM tax_group_components g
       JOIN tax_definitions td ON td.id = g.component_id
       WHERE g.group_id = ? ORDER BY g.sort_order, td.name`,
    )
    .all(groupId) as TaxComponent[];
}

/** One tax of a line with a combined tax, as the line stores it. */
export interface LineTaxPart {
  tax_id: string;
  name: string;
  rate: number;
  category_code: string;
}

export interface ResolvedLineTax {
  /** The line's rate: for a combined tax, the sum of its parts. */
  rate: number;
  /** The taxes of a combined tax; null for a line with one tax. */
  parts: LineTaxPart[] | null;
}

/**
 * The tax a document line is stored and totalled with. A combined tax is
 * taken apart into its taxes, each worked out on the line amount. Like
 * lineTaxRate, a new document takes each part's rate from its definition and
 * an edit ("line") keeps the rate sent for that part in the line's `taxes`.
 * Any other line has one tax, at lineTaxRate.
 */
export function resolveLineTax(
  item: {
    tax_id?: string | null;
    tax_rate?: number | null;
    taxes?: { tax_id?: string | null; tax_rate?: number | null }[] | null;
  },
  prefer: "definition" | "line",
): ResolvedLineTax {
  if (item.tax_id) {
    const components = getTaxComponents(item.tax_id);
    if (components.length > 1) {
      const sent = new Map<string, number>();
      for (const tax of item.taxes ?? []) {
        if (tax.tax_id && typeof tax.tax_rate === "number") sent.set(tax.tax_id, tax.tax_rate);
      }
      const parts = components.map((c) => ({
        tax_id: c.id,
        name: c.name,
        category_code: c.category_code,
        rate: prefer === "line" ? (sent.get(c.id) ?? c.rate) : c.rate,
      }));
      return { rate: combinedRate(parts.map((p) => p.rate)), parts };
    }
  }
  return { rate: lineTaxRate(item, prefer), parts: null };
}

function withComponents(defs: TaxDefinition[]): TaxDefinitionWithComponents[] {
  if (defs.length === 0) return [];
  const rows = getDb()
    .query(
      `SELECT g.group_id, ${COMPONENT_COLUMNS} FROM tax_group_components g
       JOIN tax_definitions td ON td.id = g.component_id
       ORDER BY g.sort_order, td.name`,
    )
    .all() as (TaxComponent & { group_id: string })[];
  const byGroup = new Map<string, TaxComponent[]>();
  for (const { group_id, ...component } of rows) {
    const list = byGroup.get(group_id) ?? [];
    list.push(component);
    byGroup.set(group_id, list);
  }
  return defs.map((def) => ({ ...def, components: byGroup.get(def.id) ?? [] }));
}

export function listTaxDefinitions(): TaxDefinitionWithComponents[] {
  const db = getDb();
  return withComponents(
    db.query("SELECT * FROM tax_definitions ORDER BY name").all() as TaxDefinition[],
  );
}

export function getTaxDefinition(id: string): TaxDefinitionWithComponents | null {
  const db = getDb();
  const def = db
    .query("SELECT * FROM tax_definitions WHERE id = ?")
    .get(id) as TaxDefinition | null;
  return def ? withComponents([def])[0] : null;
}

/** Whether the tax is part of some combined tax. */
function isComponent(id: string): boolean {
  return !!getDb()
    .query("SELECT 1 FROM tax_group_components WHERE component_id = ? LIMIT 1")
    .get(id);
}

/**
 * The taxes a combined tax would be made of, checked: two or more different
 * taxes that exist and don't combine others themselves. Throws a 400 that
 * says what is wrong.
 */
function checkComponents(groupId: string | null, ids: string[]): TaxComponent[] {
  const unique = [...new Set(ids)];
  const fail = (message: string): never => {
    throw new HttpError(400, message, { component_ids: [message] }, "VALIDATION_FAILED");
  };
  if (unique.length < 2) fail("A combined tax needs at least two taxes.");
  if (groupId && unique.includes(groupId)) fail("A combined tax can't include itself.");
  if (groupId && isComponent(groupId)) {
    fail("This tax is part of a combined tax, so it can't combine other taxes.");
  }
  const db = getDb();
  return unique.map((id) => {
    const def = db
      .query(`SELECT ${COMPONENT_COLUMNS} FROM tax_definitions td WHERE td.id = ?`)
      .get(id) as TaxComponent | null;
    if (!def) return fail(`Tax ${id} doesn't exist.`);
    if (getTaxComponents(id).length > 0) fail(`"${def.name}" is a combined tax itself.`);
    return def;
  });
}

/** Stores the parts of a combined tax and gives it their summed rate. */
function setComponents(groupId: string, components: TaxComponent[]): void {
  const db = getDb();
  db.run("DELETE FROM tax_group_components WHERE group_id = ?", [groupId]);
  const insert = db.prepare(
    "INSERT INTO tax_group_components (group_id, component_id, sort_order) VALUES (?, ?, ?)",
  );
  components.forEach((c, i) => {
    insert.run(groupId, c.id, i);
  });
  db.run("UPDATE tax_definitions SET rate = ? WHERE id = ?", [
    combinedRate(components.map((c) => c.rate)),
    groupId,
  ]);
}

/** A changed rate changes the rate of every combined tax that includes it. */
function refreshCombinedRates(componentId: string): void {
  const db = getDb();
  const groups = db
    .query("SELECT DISTINCT group_id FROM tax_group_components WHERE component_id = ?")
    .all(componentId) as { group_id: string }[];
  for (const { group_id } of groups) {
    db.run("UPDATE tax_definitions SET rate = ? WHERE id = ?", [
      combinedRate(getTaxComponents(group_id).map((c) => c.rate)),
      group_id,
    ]);
  }
}

/** The tax definition new document lines start with: the one marked as the default. */
export function getDefaultTaxDefinition(): TaxDefinition | null {
  return getDb()
    .query("SELECT * FROM tax_definitions WHERE is_default = 1 ORDER BY name LIMIT 1")
    .get() as TaxDefinition | null;
}

/** Marks one tax definition as the default, or none (null). False for an unknown id. */
export function setDefaultTaxDefinition(id: string | null): boolean {
  const db = getDb();
  if (id && !db.query("SELECT id FROM tax_definitions WHERE id = ?").get(id)) return false;
  db.run("UPDATE tax_definitions SET is_default = CASE WHEN id = ? THEN 1 ELSE 0 END", [id ?? ""]);
  return true;
}

export interface TaxDefinitionInput extends Partial<TaxDefinition> {
  /** Two or more taxes make this a combined tax; [] makes it a tax with one rate. */
  component_ids?: string[];
}

export function createTaxDefinition(data: TaxDefinitionInput): TaxDefinitionWithComponents {
  const db = getDb();
  const id = crypto.randomBytes(16).toString("hex");
  const components = data.component_ids?.length ? checkComponents(null, data.component_ids) : null;
  if (!components && typeof data.rate !== "number") {
    throw new HttpError(400, "rate: Required", { rate: ["Required"] }, "VALIDATION_FAILED");
  }

  db.transaction(() => {
    db.run(
      "INSERT INTO tax_definitions (id, name, rate, description, category_code, vendor_tax_id, is_default, is_active) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
      [
        id,
        data.name!,
        components ? 0 : data.rate!,
        data.description || null,
        data.category_code || "S",
        data.vendor_tax_id || null,
        data.is_default ?? 0,
        data.is_active ?? 1,
      ],
    );
    if (components) setComponents(id, components);
    // There is one default: a new one takes over.
    if (data.is_default) setDefaultTaxDefinition(id);
  })();

  return getTaxDefinition(id)!;
}

export function updateTaxDefinition(
  id: string,
  data: TaxDefinitionInput,
): TaxDefinitionWithComponents | null {
  const db = getDb();
  const existing = db
    .query("SELECT is_default, is_active, rate, vendor_tax_id FROM tax_definitions WHERE id = ?")
    .get(id) as {
    is_default: number;
    is_active: number;
    rate: number;
    vendor_tax_id: string | null;
  } | null;
  if (!existing) return null;

  // Left out, the parts stay as they are, so a client that doesn't know
  // combined taxes can rename one without breaking it apart.
  const wasCombined = getTaxComponents(id).length > 0;
  const components =
    data.component_ids === undefined
      ? wasCombined
        ? getTaxComponents(id)
        : null
      : data.component_ids.length
        ? checkComponents(id, data.component_ids)
        : null;
  if (!components && typeof data.rate !== "number") {
    throw new HttpError(400, "rate: Required", { rate: ["Required"] }, "VALIDATION_FAILED");
  }

  // Left out, the default mark and the active flag stay as they are: an edit
  // of the default rate's name keeps it the default.
  const isDefault = data.is_default ?? existing.is_default;
  db.transaction(() => {
    db.run(
      "UPDATE tax_definitions SET name = ?, rate = ?, description = ?, category_code = ?, vendor_tax_id = ?, is_default = ?, is_active = ? WHERE id = ?",
      [
        data.name!,
        components ? existing.rate : data.rate!,
        data.description || null,
        data.category_code || "S",
        // Left out, the registration number stays, like the parts above.
        data.vendor_tax_id === undefined ? existing.vendor_tax_id : data.vendor_tax_id || null,
        isDefault,
        data.is_active ?? existing.is_active,
        id,
      ],
    );
    if (components) setComponents(id, components);
    else if (wasCombined) db.run("DELETE FROM tax_group_components WHERE group_id = ?", [id]);
    refreshCombinedRates(id);
    if (isDefault) setDefaultTaxDefinition(id);
  })();

  return getTaxDefinition(id)!;
}

export function deleteTaxDefinition(id: string): { success: boolean; error?: string } {
  const db = getDb();

  if (isComponent(id)) {
    return {
      success: false,
      error:
        "Cannot delete a tax that is part of a combined tax. Remove it from the combined tax first.",
    };
  }

  const usedInProducts = db
    .query("SELECT COUNT(*) as count FROM products WHERE tax_id = ?")
    .get(id) as { count: number };
  const usedInItems = db
    .query(
      `SELECT (SELECT COUNT(*) FROM invoice_items WHERE tax_id = ?)
            + (SELECT COUNT(*) FROM quote_items WHERE tax_id = ?)
            + (SELECT COUNT(*) FROM expenses WHERE tax_id = ?)
            + (SELECT COUNT(*) FROM recurring_expenses WHERE tax_id = ?) as count`,
    )
    .get(id, id, id, id) as { count: number };

  if (usedInProducts.count > 0 || usedInItems.count > 0) {
    return { success: false, error: "Cannot delete tax definition that is in use" };
  }

  db.transaction(() => {
    db.run("DELETE FROM tax_group_components WHERE group_id = ?", [id]);
    db.run("DELETE FROM tax_definitions WHERE id = ?", [id]);
  })();
  return { success: true };
}
