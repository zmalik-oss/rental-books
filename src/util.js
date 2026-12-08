import { TIMEZONE } from "./config.js";

export const TZ = TIMEZONE;

export function today(d = new Date()) {
  return new Intl.DateTimeFormat("en-CA", { timeZone: TZ, year: "numeric", month: "2-digit", day: "2-digit" }).format(d);
}

export function weekday(d = new Date()) {
  return new Intl.DateTimeFormat("en-US", { timeZone: TZ, weekday: "short" }).format(d);
}

export const cents = (dollars) => (dollars === null || dollars === undefined || dollars === "" ? null : Math.round(Number(dollars) * 100));

export function money(c) {
  if (c === null || c === undefined) return "?";
  const neg = c < 0;
  const s = (Math.abs(c) / 100).toLocaleString("en-US", { minimumFractionDigits: c % 100 === 0 ? 0 : 2, maximumFractionDigits: 2 });
  return (neg ? "-$" : "$") + s;
}

export const isDate = (s) => typeof s === "string" && /^\d{4}-\d{2}-\d{2}$/.test(s);
export const isPeriod = (s) => typeof s === "string" && /^\d{4}-\d{2}$/.test(s);

export function nextPeriod(p) {
  let [y, m] = p.split("-").map(Number);
  m += 1;
  if (m > 12) { m = 1; y += 1; }
  return `${y}-${String(m).padStart(2, "0")}`;
}

export function monthName(p) {
  const [y, m] = p.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, 15)).toLocaleString("en-US", { month: "long", year: "numeric", timeZone: "UTC" });
}

export const norm = (s) => String(s || "").trim().toLowerCase().replace(/[’']/g, "'").replace(/\s+/g, " ");

export function randomToken(bytes = 24) {
  const a = new Uint8Array(bytes);
  crypto.getRandomValues(a);
  return [...a].map((b) => b.toString(16).padStart(2, "0")).join("");
}
