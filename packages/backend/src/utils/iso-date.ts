import { z } from "zod";
import { optionalIsoDate } from "./service-period";

const dateWithTime = z.iso.datetime({ local: true, offset: true });

/** A script may send a time with a date: only the day is kept, as written. */
const dayOnly = (v: unknown) =>
  dateWithTime.safeParse(v).success ? (v as string).slice(0, 10) : v;

/** A date that exists, written as YYYY-MM-DD. */
export const isoDay = z.preprocess(dayOnly, z.iso.date());

/** The same; empty or null for none. */
export const optionalIsoDay = z.preprocess(dayOnly, optionalIsoDate).optional();
