// Text for dates, amounts and counts. Times are local, dates look like
// "Jan 13, 14:00".
import { DAY } from "../shared.ts";

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

const unixNow = () => Math.floor(Date.now() / 1000);

export function formatDate(time: number, now = unixNow()): string {
  const d = new Date(time * 1000);
  const text = `${MONTHS[d.getMonth()]} ${d.getDate()}`;
  // Saved tenders can be old enough for the year to matter.
  return Math.abs(time - now) > 180 * DAY ? `${text}, ${d.getFullYear()}` : text;
}

export function formatTime(time: number, now = unixNow()): string {
  const d = new Date(time * 1000);
  const two = (n: number) => String(n).padStart(2, "0");
  return `${formatDate(time, now)}, ${two(d.getHours())}:${two(d.getMinutes())}`;
}

/** Calendar days from now until `time`. */
export function daysUntil(time: number, now = unixNow()): number {
  const day = (t: number) => {
    const d = new Date(t * 1000);
    return Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()) / 86400000;
  };
  return day(time) - day(now);
}

export const count = (n: number, noun: string) => `${n} ${noun}${n === 1 ? "" : "s"}`;

/** "14 days left", or "Closes today" on the last day. */
export function timeLeft(expiresAt: number, now = unixNow()): string {
  if (now >= expiresAt) return "Closed";
  const days = daysUntil(expiresAt, now);
  return days === 0 ? "Closes today" : `${count(days, "day")} left`;
}

/** Adds thousands separators to a price as the protocol writes it. */
export function formatPrice(price: string): string {
  const [whole, fraction] = price.split(".");
  const grouped = whole!.replace(/\B(?=(\d{3})+$)/g, ",");
  return fraction === undefined ? grouped : `${grouped}.${fraction}`;
}

/** Removes well-placed thousands separators from a typed price, and returns anything else unchanged. */
export function parsePrice(typed: string): string {
  const text = typed.trim();
  return /^\d{1,3}(,\d{3})+(\.\d+)?$/.test(text) ? text.replaceAll(",", "") : text;
}
