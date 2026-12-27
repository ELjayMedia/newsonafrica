/**
 * Loads the rows behind an advertiser campaign report (NOA-183).
 *
 * Server-only, admin-gated callers only: reads `ad_events` and
 * `analytics_page_views` with the service role. Every query is scoped to the
 * one campaign and the report window, so a report can never include another
 * advertiser's events.
 */
import "server-only";

import { createLogger } from "@/lib/log";
import { createAdminClient } from "@/lib/supabase/admin";

import {
  buildCampaignReport,
  reportWindowBounds,
  type CampaignEventInput,
  type CampaignReport,
  type PageViewInput,
} from "./campaign-report";

const log = createLogger("commercial:campaign-report");

const PAGE_SIZE = 1000;
/** Hard ceiling so a runaway campaign can't exhaust the server. */
const MAX_ROWS = 200_000;

export type CampaignReportQuery = {
  campaignId: string;
  from?: string | null;
  to?: string | null;
  bookedImpressions?: number | null;
};

export class CampaignReportTooLargeError extends Error {}

async function fetchAll<T>(
  load: (
    fromRow: number,
    toRow: number,
  ) => PromiseLike<{ data: T[] | null; error: { message: string } | null }>,
): Promise<T[]> {
  const rows: T[] = [];
  for (let offset = 0; ; offset += PAGE_SIZE) {
    const { data, error } = await load(offset, offset + PAGE_SIZE - 1);
    if (error) throw new Error(error.message);
    const page = data ?? [];
    rows.push(...page);
    if (rows.length > MAX_ROWS) {
      throw new CampaignReportTooLargeError(
        "Narrow the date range: this report has too many events to build at once.",
      );
    }
    if (page.length < PAGE_SIZE) return rows;
  }
}

export async function loadCampaignReport(query: CampaignReportQuery): Promise<CampaignReport> {
  const campaignId = query.campaignId.trim();
  const { startUtc, endUtcExclusive } = reportWindowBounds(query.from, query.to);
  const db = createAdminClient();

  const events = await fetchAll<CampaignEventInput>((a, b) => {
    let q = db
      .from("ad_events")
      .select(
        "created_at, event_type, placement_type, campaign_id, sponsor_name, edition_code, vertical, article_id, session_id",
      )
      .eq("campaign_id", campaignId);
    if (startUtc) q = q.gte("created_at", startUtc);
    if (endUtcExclusive) q = q.lt("created_at", endUtcExclusive);
    return q.order("created_at", { ascending: true }).order("id", { ascending: true }).range(a, b);
  });

  const articleIds = [
    ...new Set(events.map((e) => e.article_id).filter((id): id is number => id != null)),
  ];

  let pageViews: PageViewInput[] | null = [];
  if (articleIds.length > 0) {
    try {
      pageViews = await fetchAll<PageViewInput>((a, b) => {
        let q = db
          .from("analytics_page_views")
          .select("created_at, article_id, session_id, content_type")
          .eq("content_type", "article")
          .in("article_id", articleIds);
        if (startUtc) q = q.gte("created_at", startUtc);
        if (endUtcExclusive) q = q.lt("created_at", endUtcExclusive);
        return q
          .order("created_at", { ascending: true })
          .order("id", { ascending: true })
          .range(a, b);
      });
    } catch (error) {
      if (error instanceof CampaignReportTooLargeError) throw error;
      // Views are a secondary metric: report them as unavailable, not zero.
      log.warn("Page views unavailable for campaign report", { campaignId, err: error });
      pageViews = null;
    }
  }

  return buildCampaignReport({
    campaignId,
    events,
    pageViews,
    from: query.from,
    to: query.to,
    bookedImpressions: query.bookedImpressions,
  });
}
