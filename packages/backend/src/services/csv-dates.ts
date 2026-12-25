import {
  type DateOrder,
  type DateRead,
  detectDateOrder,
  firstUnprovenDate,
} from "../utils/csv-values";
import { getSetting } from "./settings.service";

/**
 * How the dates of a CSV file are read: by the file itself, else by the
 * workspace's date format and region. `date_read` is for the preview, so that
 * whoever imports the file sees how one like 05/12/2026 was read.
 */
export function readDateOrder(values: string[]): { order: DateOrder; date_read: DateRead | null } {
  const order = detectDateOrder(
    values,
    getSetting("date_format") ?? undefined,
    getSetting("locale") ?? undefined,
  );
  return { order, date_read: firstUnprovenDate(values, order) };
}
