import { describe, expect, it } from "vitest";

import {
  buildCampaignReport,
  campaignReportToCsv,
  ctrPercent,
  localReportDate,
  parseCampaignReportParams,
  reportWindowBounds,
  type CampaignEventInput,
  type PageViewInput,
} from "./campaign-report";

function ev(over: Partial<CampaignEventInput> = {}): CampaignEventInput {
  return {
    created_at: "2027-01-10T08:00:00.000Z",
    event_type: "impression",
    placement_type: "native",
    campaign_id: "demo-1",
    sponsor_name: "Demo Sponsor",
    edition_code: "sz",
    vertical: "business",
    article_id: 101,
    session_id: "s1",
    ...over,
  };
}

function pv(over: Partial<PageViewInput> = {}): PageViewInput {
  return {
    created_at: "2027-01-10T08:00:00.000Z",
    article_id: 101,
    session_id: "r1",
    content_type: "article",
    ...over,
  };
}

describe("ctrPercent", () => {
  it("rounds to two decimals and is null without impressions", () => {
    expect(ctrPercent(3, 1)).toBe(33.33);
    expect(ctrPercent(200, 3)).toBe(1.5);
    expect(ctrPercent(0, 0)).toBeNull();
    expect(ctrPercent(0, 4)).toBeNull();
  });
});

describe("time zone handling", () => {
  it("buckets days in Africa/Mbabane (UTC+2)", () => {
    expect(localReportDate("2027-01-10T21:59:59.000Z")).toBe("2027-01-10");
    expect(localReportDate("2027-01-10T22:00:00.000Z")).toBe("2027-01-11");
  });

  it("turns an inclusive local window into UTC bounds", () => {
    expect(reportWindowBounds("2027-01-10", "2027-01-12")).toEqual({
      startUtc: "2027-01-09T22:00:00.000Z",
      endUtcExclusive: "2027-01-12T22:00:00.000Z",
    });
    expect(reportWindowBounds(null, "bad")).toEqual({ startUtc: null, endUtcExclusive: null });
  });
});

describe("buildCampaignReport", () => {
  const events = [
    ev(),
    ev({ session_id: "s2" }),
    ev({ session_id: "s3", edition_code: "za", created_at: "2027-01-10T23:30:00.000Z" }),
    ev({ event_type: "click" }),
    ev({ placement_type: "sponsored_card", article_id: null, vertical: null }),
    ev({ campaign_id: "other-advertiser" }),
    ev({ campaign_id: "other-advertiser", event_type: "click" }),
  ];

  it("counts only the selected campaign, deterministically", () => {
    const r = buildCampaignReport({ campaignId: "demo-1", events, pageViews: [] });
    expect(r.totals.impressions).toBe(4);
    expect(r.totals.clicks).toBe(1);
    expect(r.totals.ctrPercent).toBe(25);
    expect(r.totals.uniqueSessions).toBe(3);
    expect(r.excludedEvents).toBe(2);
    expect(r.sponsorNames).toEqual(["Demo Sponsor"]);
    // Same input, same output.
    expect(buildCampaignReport({ campaignId: "demo-1", events, pageViews: [] })).toEqual(r);
  });

  it("breaks down by placement, edition, section and local day", () => {
    const r = buildCampaignReport({ campaignId: "demo-1", events, pageViews: [] });
    expect(r.byPlacement).toEqual([
      { key: "native", impressions: 3, clicks: 1, ctrPercent: 33.33 },
      { key: "sponsored_card", impressions: 1, clicks: 0, ctrPercent: 0 },
    ]);
    expect(r.byEdition.map((x) => x.key)).toEqual(["sz", "za"]);
    expect(r.byVertical.find((x) => x.key === "(none)")?.impressions).toBe(1);
    // 23:30 UTC on the 10th is the 11th in Mbabane.
    expect(r.byDay).toEqual([
      { date: "2027-01-10", impressions: 3, clicks: 1, ctrPercent: 33.33 },
      { date: "2027-01-11", impressions: 1, clicks: 0, ctrPercent: 0 },
    ]);
  });

  it("applies the local-date window to events and page views", () => {
    const r = buildCampaignReport({
      campaignId: "demo-1",
      events,
      pageViews: [pv(), pv({ created_at: "2027-01-10T23:30:00.000Z", session_id: "r2" })],
      from: "2027-01-10",
      to: "2027-01-10",
    });
    expect(r.totals.impressions).toBe(3);
    expect(r.totals.articleViews).toBe(1);
    expect(r.window).toEqual({ from: "2027-01-10", to: "2027-01-10" });
  });

  it("joins article views only for the campaign's own articles", () => {
    const r = buildCampaignReport({
      campaignId: "demo-1",
      events,
      pageViews: [
        pv(),
        pv({ session_id: "r1" }),
        pv({ session_id: "r2" }),
        pv({ article_id: 999 }),
        pv({ content_type: "home" }),
      ],
    });
    expect(r.totals.articleViews).toBe(3);
    expect(r.totals.uniqueArticleReaders).toBe(2);
    expect(r.byArticle).toEqual([
      {
        articleId: 101,
        impressions: 3,
        clicks: 1,
        ctrPercent: 33.33,
        articleViews: 3,
        uniqueReaders: 2,
      },
    ]);
  });

  it("reports delivery against a booked target", () => {
    const r = buildCampaignReport({
      campaignId: "demo-1",
      events,
      pageViews: [],
      bookedImpressions: 10,
    });
    expect(r.delivery).toEqual({
      bookedImpressions: 10,
      deliveredPercent: 40,
      remainingImpressions: 6,
    });
    const over = buildCampaignReport({
      campaignId: "demo-1",
      events,
      pageViews: [],
      bookedImpressions: 2,
    });
    expect(over.delivery.remainingImpressions).toBe(0);
    expect(over.delivery.deliveredPercent).toBe(200);
  });

  it("labels missing metrics instead of inventing them", () => {
    const r = buildCampaignReport({ campaignId: "demo-1", events, pageViews: null });
    expect(r.totals.articleViews).toBeNull();
    expect(r.delivery.deliveredPercent).toBeNull();
    const names = r.unavailable.map((u) => u.metric);
    expect(names).toContain("Delivery against booking");
    expect(names).toContain("Sponsored article views");
    expect(names).toContain("Engaged time and scroll depth");
  });

  it("handles a campaign with no events", () => {
    const r = buildCampaignReport({ campaignId: "empty", events, pageViews: [] });
    expect(r.totals).toMatchObject({ impressions: 0, clicks: 0, ctrPercent: null });
    expect(r.firstEventAt).toBeNull();
  });

  it("rejects a reversed window and an empty campaign id", () => {
    expect(() =>
      buildCampaignReport({ campaignId: "demo-1", events, from: "2027-02-01", to: "2027-01-01" }),
    ).toThrow(/start date/);
    expect(() => buildCampaignReport({ campaignId: "  ", events })).toThrow();
  });
});

describe("campaignReportToCsv", () => {
  it("exports the scoped report with not-available markers", () => {
    const csv = campaignReportToCsv(
      buildCampaignReport({ campaignId: "demo-1", events: [ev(), ev({ event_type: "click" })] }),
    );
    expect(csv).toContain("Campaign,demo-1\r\n");
    expect(csv).toContain("Impressions,1\r\n");
    expect(csv).toContain("CTR (%),100\r\n");
    expect(csv).toContain("Booked impressions,not available\r\n");
    expect(csv).toContain("Sponsored article views,not available\r\n");
    expect(csv).not.toContain("other-advertiser");
  });

  it("quotes commas and neutralises formula injection", () => {
    const csv = campaignReportToCsv(
      buildCampaignReport({
        campaignId: "demo-1",
        events: [ev({ sponsor_name: "=HYPERLINK(1)" }), ev({ vertical: "News, Sport" })],
      }),
    );
    expect(csv).toContain("'=HYPERLINK(1)");
    expect(csv).toContain('"News, Sport"');
  });
});

describe("parseCampaignReportParams", () => {
  it("reads filters and ignores bad numbers", () => {
    expect(
      parseCampaignReportParams(new URLSearchParams("campaign=demo-1&from=2027-01-01&booked=5000")),
    ).toEqual({
      campaignId: "demo-1",
      from: "2027-01-01",
      to: null,
      bookedImpressions: 5000,
    });
    expect(
      parseCampaignReportParams({ campaign: "x", booked: "-5" })?.bookedImpressions,
    ).toBeNull();
    expect(parseCampaignReportParams({})).toBeNull();
  });
});
