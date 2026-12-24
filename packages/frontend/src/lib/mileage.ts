import { formatUnitPrice } from "@/lib/unit-price";
import { formatNumber, round2 } from "@/lib/utils";

export const DISTANCE_UNITS = ["km", "mi"] as const;

/** A distance driven and what one unit of it costs. */
export interface Mileage {
  distance: number;
  distance_unit: string;
  distance_rate: number;
}

/** What a mileage expense comes to before tax, as the server works it out. */
export const mileageAmount = ({ distance, distance_rate }: Mileage): number =>
  round2(distance * distance_rate);

/** "120 km × €0.30" */
export function formatMileage(mileage: Mileage, currency: string): string {
  const { distance, distance_unit, distance_rate } = mileage;
  const rate = formatUnitPrice({ quantity: distance, unit_price: distance_rate }, currency);
  return `${formatNumber(distance, { maximumFractionDigits: 4 })} ${distance_unit} × ${rate}`;
}
