/**
 * Advertiser campaign report (NOA-183).
 *
 * Pure calculation layer: takes the recorded campaign events (NOA-142
 * `ad_events`) and the first-party page views of the sponsored articles
 * (`analytics_page_views`) and turns them into a buyer-facing report.
 *
 * Rules:
 * - Every number comes from recorded rows. Nothing is estimated.
 * - Metrics we do not capture are reported as `null` with a reason, so the
 *   report says "not available" instead of showing a made-up figure.
 * - Days are bucketed in the Eswatini / South Africa business day
 *   (Africa/Mbabane, UTC+2, no daylight saving), which is how advertisers in
 *   the region read a campaign. The date filter uses the same day boundaries.
 */

export const REPORT_TIME_ZONE = "Africa/Mbabane";
/** Africa/Mbabane is a fixed UTC+2 zone with no daylight saving. */
const REPORT_UTC_OFFSET_HOURS = 2;

export type CampaignEventInput = {
  created_at: string;
  event_type: string;
  placement_type: string;
  campaign_id: string | null;
  sponsor_name: string | null;
  edition_code: string;
  vertical: string | null;
  article_id: number | null;
  session_id: string | null;
};

export type PageViewInput = {
  created_at: string;
  article_id: number | null;
  session_id: string;
  content_type: string;
};

export type DeliveryTotals = {
  impressions: number;
  clicks: number;
  /** Click-through rate in percent, two decimals. Null when there are no impressions. */
  ctrPercent: number | null;
};

export type BreakdownRow = DeliveryTotals & { key: string };

export type DailyRow = DeliveryTotals & { date: string };

export type ArticleRow = DeliveryTotals & {
  articleId: number;
  articleViews: number;
  uniqueReaders: number;
};

export type UnavailableMetric = { metric: string; reason: string };

export type CampaignReport = {
  campaignId: string;
  sponsorNames: string[];
  timeZone: string;
  /** Inclusive report window as local dates (YYYY-MM-DD), or null when open. */
  window: { from: string | null; to: string | null };
  firstEventAt: string | null;
  lastEventAt: string | null;
  totals: DeliveryTotals & {
    uniqueSessions: number;
    articleViews: number | null;
    uniqueArticleReaders: number | null;
  };
  delivery: {
    bookedImpressions: number | null;
    /** Delivered impressions as a percent of booked, two decimals. */
    deliveredPercent: number | null;
    remainingImpressions: number | null;
  };
  byPlacement: BreakdownRow[];
  byEdition: BreakdownRow[];
  byVertical: BreakdownRow[];
  byDay: DailyRow[];
  byArticle: ArticleRow[];
  unavailable: UnavailableMetric[];
  /** Events dropped because they belong to another campaign or fall outside the window. */
  excludedEvents: number;
};

export type BuildCampaignReportInput = {
  campaignId: string;
  events: CampaignEventInput[];
  pageViews?: PageViewInput[] | null;
  from?: string | null;
  to?: string | null;
  bookedImpressions?: number | null;
};

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

/** Validate a YYYY-MM-DD date string. */
export function isReportDate(value: string | null | undefined): value is string {
  if (!value || !DATE_RE.test(value)) return false;
  const parsed = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
}

/** The local (Africa/Mbabane) calendar date of an ISO timestamp. */
export function localReportDate(timestamp: string): string {
  const ms = new Date(timestamp).getTime();
  if (Number.isNaN(ms)) throw new Error(`Invalid timestamp: ${timestamp}`);
  return new Date(ms + REPORT_UTC_OFFSET_HOURS * 3_600_000).toISOString().slice(0, 10);
}

/**
 * UTC instants bounding an inclusive local-date window: [start, endExclusive).
 * Used both for the database query and for in-memory filtering.
 */
export function reportWindowBounds(
  from?: string | null,
  to?: string | null,
): { startUtc: string | null; endUtcExclusive: string | null } {
  const toUtc = (date: string, addDays: number) => {
    const base = Date.parse(`${date}T00:00:00Z`) + addDays * 86_400_000;
    return new Date(base - REPORT_UTC_OFFSET_HOURS * 3_600_000).toISOString();
  };
  return {
    startUtc: isReportDate(from) ? toUtc(from, 0) : null,
    endUtcExclusive: isReportDate(to) ? toUtc(to, 1) : null,
  };
}

/** CTR in percent rounded to two decimals; null with no impressions. */
export function ctrPercent(impressions: number, clicks: number): number | null {
  if (impressions <= 0) return null;
  return Math.round((clicks / impressions) * 10_000) / 100;
}

function inWindow(timestamp: string, bounds: ReturnType<typeof reportWindowBounds>): boolean {
  const ms = Date.parse(timestamp);
  if (Number.isNaN(ms)) return false;
  if (bounds.startUtc && ms < Date.parse(bounds.startUtc)) return false;
  if (bounds.endUtcExclusive && ms >= Date.parse(bounds.endUtcExclusive)) return false;
  return true;
}

type Counter = { impressions: number; clicks: number };

function bump(map: Map<string, Counter>, key: string, eventType: string) {
  const row = map.get(key) ?? { impressions: 0, clicks: 0 };
  if (eventType === "impression") row.impressions += 1;
  else if (eventType === "click") row.clicks += 1;
  map.set(key, row);
}

function toRows(map: Map<string, Counter>): BreakdownRow[] {
  return [...map.entries()]
    .map(([key, c]) => ({ key, ...c, ctrPercent: ctrPercent(c.impressions, c.clicks) }))
    .sort((a, b) => b.impressions - a.impressions || a.key.localeCompare(b.key));
}

export function buildCampaignReport(input: BuildCampaignReportInput): CampaignReport {
  const campaignId = input.campaignId.trim();
  if (!campaignId) throw new Error("campaignId is required");

  const from = isReportDate(input.from) ? input.from : null;
  const to = isReportDate(input.to) ? input.to : null;
  if (from && to && from > to) throw new Error("The start date must be on or before the end date");
  const bounds = reportWindowBounds(from, to);

  const byPlacement = new Map<string, Counter>();
  const byEdition = new Map<string, Counter>();
  const byVertical = new Map<string, Counter>();
  const byDay = new Map<string, Counter>();
  const byArticle = new Map<number, Counter>();
  const sponsors = new Set<string>();
  const sessions = new Set<string>();
  let impressions = 0;
  let clicks = 0;
  let excluded = 0;
  let first: string | null = null;
  let last: string | null = null;

  for (const event of input.events) {
    // Scope strictly to the selected campaign, even if the caller passed more.
    if (event.campaign_id !== campaignId || !inWindow(event.created_at, bounds)) {
      excluded += 1;
      continue;
    }
    if (event.event_type !== "impression" && event.event_type !== "click") {
      excluded += 1;
      continue;
    }

    if (event.event_type === "impression") impressions += 1;
    else clicks += 1;

    if (event.sponsor_name) sponsors.add(event.sponsor_name);
    if (event.session_id) sessions.add(event.session_id);
    if (!first || event.created_at < first) first = event.created_at;
    if (!last || event.created_at > last) last = event.created_at;

    bump(byPlacement, event.placement_type, event.event_type);
    bump(byEdition, event.edition_code, event.event_type);
    bump(byVertical, event.vertical ?? "(none)", event.event_type);
    bump(byDay, localReportDate(event.created_at), event.event_type);
    if (event.article_id != null) {
      const row = byArticle.get(event.article_id) ?? { impressions: 0, clicks: 0 };
      if (event.event_type === "impression") row.impressions += 1;
      else row.clicks += 1;
      byArticle.set(event.article_id, row);
    }
  }

  // Article views: first-party page views of the campaign's sponsored articles
  // within the same window. Null (not zero) when page views weren't supplied.
  const viewsSupplied = Array.isArray(input.pageViews);
  const viewsByArticle = new Map<number, { views: number; readers: Set<string> }>();
  const allReaders = new Set<string>();
  let totalViews = 0;
  if (viewsSupplied) {
    for (const view of input.pageViews ?? []) {
      if (view.article_id == null || !byArticle.has(view.article_id)) continue;
      if (view.content_type !== "article" || !inWindow(view.created_at, bounds)) continue;
      const row = viewsByArticle.get(view.article_id) ?? { views: 0, readers: new Set<string>() };
      row.views += 1;
      row.readers.add(view.session_id);
      viewsByArticle.set(view.article_id, row);
      allReaders.add(view.session_id);
      totalViews += 1;
    }
  }

  const booked =
    typeof input.bookedImpressions === "number" &&
    Number.isFinite(input.bookedImpressions) &&
    input.bookedImpressions > 0
      ? Math.floor(input.bookedImpressions)
      : null;

  const unavailable: UnavailableMetric[] = [
    {
      metric: "Engaged time and scroll depth",
      reason: "Not captured yet. NewsOnAfrica records page views, impressions and clicks only.",
    },
    {
      metric: "Conversions after the click",
      reason: "Happen on the advertiser's own site, which we can't see.",
    },
  ];
  if (booked == null) {
    unavailable.push({
      metric: "Delivery against booking",
      reason: "No booked impression target was entered for this campaign.",
    });
  }
  if (!viewsSupplied) {
    unavailable.push({
      metric: "Sponsored article views",
      reason: "Page view data couldn't be read for this report.",
    });
  }

  return {
    campaignId,
    sponsorNames: [...sponsors].sort(),
    timeZone: REPORT_TIME_ZONE,
    window: { from, to },
    firstEventAt: first,
    lastEventAt: last,
    totals: {
      impressions,
      clicks,
      ctrPercent: ctrPercent(impressions, clicks),
      uniqueSessions: sessions.size,
      articleViews: viewsSupplied ? totalViews : null,
      uniqueArticleReaders: viewsSupplied ? allReaders.size : null,
    },
    delivery: {
      bookedImpressions: booked,
      deliveredPercent: booked ? Math.round((impressions / booked) * 10_000) / 100 : null,
      remainingImpressions: booked ? Math.max(booked - impressions, 0) : null,
    },
    byPlacement: toRows(byPlacement),
    byEdition: toRows(byEdition),
    byVertical: toRows(byVertical),
    byDay: [...byDay.entries()]
      .map(([date, c]) => ({ date, ...c, ctrPercent: ctrPercent(c.impressions, c.clicks) }))
      .sort((a, b) => a.date.localeCompare(b.date)),
    byArticle: [...byArticle.entries()]
      .map(([articleId, c]) => {
        const views = viewsByArticle.get(articleId);
        return {
          articleId,
          ...c,
          ctrPercent: ctrPercent(c.impressions, c.clicks),
          articleViews: views?.views ?? 0,
          uniqueReaders: views?.readers.size ?? 0,
        };
      })
      .sort((a, b) => b.impressions - a.impressions || a.articleId - b.articleId),
    unavailable,
    excludedEvents: excluded,
  };
}

function csvCell(value: string | number | null): string {
  if (value == null) return "not available";
  const text = String(value);
  // Neutralise spreadsheet formula injection from free-text fields.
  const safe = /^[=+\-@\t\r]/.test(text) ? `'${text}` : text;
  return /[",\n\r]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
}

function csvLine(cells: Array<string | number | null>): string {
  return cells.map(csvCell).join(",");
}

/** CSV export a buyer can open in Excel or Google Sheets. */
export function campaignReportToCsv(report: CampaignReport): string {
  const lines: string[] = [];
  lines.push(csvLine(["NewsOnAfrica campaign report"]));
  lines.push(csvLine(["Campaign", report.campaignId]));
  lines.push(csvLine(["Sponsor", report.sponsorNames.join("; ") || null]));
  lines.push(csvLine(["Period from", report.window.from ?? "campaign start"]));
  lines.push(csvLine(["Period to", report.window.to ?? "latest event"]));
  lines.push(csvLine(["Time zone", report.timeZone]));
  lines.push("");
  lines.push(csvLine(["Metric", "Value"]));
  lines.push(csvLine(["Impressions", report.totals.impressions]));
  lines.push(csvLine(["Clicks", report.totals.clicks]));
  lines.push(csvLine(["CTR (%)", report.totals.ctrPercent]));
  lines.push(csvLine(["Unique sessions", report.totals.uniqueSessions]));
  lines.push(csvLine(["Sponsored article views", report.totals.articleViews]));
  lines.push(csvLine(["Unique article readers", report.totals.uniqueArticleReaders]));
  lines.push(csvLine(["Booked impressions", report.delivery.bookedImpressions]));
  lines.push(csvLine(["Delivered against booking (%)", report.delivery.deliveredPercent]));
  lines.push(csvLine(["Impressions still to deliver", report.delivery.remainingImpressions]));

  const section = (title: string, header: string, rows: BreakdownRow[]) => {
    lines.push("");
    lines.push(csvLine([title]));
    lines.push(csvLine([header, "Impressions", "Clicks", "CTR (%)"]));
    for (const row of rows)
      lines.push(csvLine([row.key, row.impressions, row.clicks, row.ctrPercent]));
  };
  section("By placement", "Placement", report.byPlacement);
  section("By edition", "Edition", report.byEdition);
  section("By section", "Section", report.byVertical);

  lines.push("");
  lines.push(csvLine(["By day"]));
  lines.push(csvLine(["Date", "Impressions", "Clicks", "CTR (%)"]));
  for (const row of report.byDay)
    lines.push(csvLine([row.date, row.impressions, row.clicks, row.ctrPercent]));

  lines.push("");
  lines.push(csvLine(["By sponsored article"]));
  lines.push(
    csvLine(["Article ID", "Impressions", "Clicks", "CTR (%)", "Article views", "Unique readers"]),
  );
  for (const row of report.byArticle) {
    lines.push(
      csvLine([
        row.articleId,
        row.impressions,
        row.clicks,
        row.ctrPercent,
        row.articleViews,
        row.uniqueReaders,
      ]),
    );
  }

  lines.push("");
  lines.push(csvLine(["Not available in this report", "Why"]));
  for (const item of report.unavailable) lines.push(csvLine([item.metric, item.reason]));

  return `${lines.join("\r\n")}\r\n`;
}

/** Parse report filters from URL search params; returns null without a campaign. */
export function parseCampaignReportParams(
  params: URLSearchParams | Record<string, string | string[] | undefined>,
) {
  const get = (key: string): string | null => {
    const value = params instanceof URLSearchParams ? params.get(key) : params[key];
    const first = Array.isArray(value) ? value[0] : value;
    return typeof first === "string" && first.trim() ? first.trim() : null;
  };
  const campaignId = get("campaign");
  if (!campaignId || campaignId.length > 120) return null;
  const bookedRaw = get("booked");
  const booked = bookedRaw && /^\d{1,9}$/.test(bookedRaw) ? Number(bookedRaw) : null;
  return { campaignId, from: get("from"), to: get("to"), bookedImpressions: booked };
}
