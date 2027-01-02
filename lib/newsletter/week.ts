/**
 * NOA-224: the newsletter week is the ISO week (Monday to Sunday) on the
 * Africa/Mbabane calendar, written like "2027-W01".
 */
export const NEWSLETTER_TIME_ZONE = "Africa/Mbabane";

export function newsletterWeekKey(now: Date, timeZone = NEWSLETTER_TIME_ZONE): string {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(now);
  const part = (type: "year" | "month" | "day") => Number(parts.find((p) => p.type === type)?.value);

  // ISO 8601: the week belongs to the year of its Thursday.
  const date = new Date(Date.UTC(part("year"), part("month") - 1, part("day")));
  const weekday = date.getUTCDay() || 7;
  date.setUTCDate(date.getUTCDate() + 4 - weekday);
  const isoYear = date.getUTCFullYear();
  const week = Math.ceil(((date.getTime() - Date.UTC(isoYear, 0, 1)) / 86_400_000 + 1) / 7);
  return `${isoYear}-W${String(week).padStart(2, "0")}`;
}
