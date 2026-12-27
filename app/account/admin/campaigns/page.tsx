import type { Metadata } from "next";

import { buttonVariants } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { requireAdmin } from "@/lib/auth/admin";
import {
  parseCampaignReportParams,
  type BreakdownRow,
  type CampaignReport,
} from "@/lib/commercial/campaign-report";
import {
  CampaignReportTooLargeError,
  loadCampaignReport,
} from "@/lib/commercial/campaign-report-data";
import { formatDate } from "@/lib/format";

export const metadata: Metadata = {
  title: "Campaign reports",
  description: "Advertiser campaign performance from recorded events.",
};

export const dynamic = "force-dynamic";

const PLACEMENT_LABEL: Record<string, string> = {
  ad_slot: "Ad slot",
  sponsored_card: "Sponsored card",
  takeover: "Takeover",
  native: "Sponsored article",
};

function pct(value: number | null): string {
  return value == null ? "Not available" : `${value.toFixed(2)}%`;
}

function count(value: number | null): string {
  return value == null ? "Not available" : value.toLocaleString("en-ZA");
}

function BreakdownTable({
  title,
  rows,
  label,
}: {
  title: string;
  rows: BreakdownRow[];
  label?: (k: string) => string;
}) {
  if (rows.length === 0) return null;
  return (
    <section className="flex flex-col gap-2">
      <h2 className="heading-sm">{title}</h2>
      <div className="overflow-x-auto rounded-xl border border-border">
        <table className="w-full text-sm">
          <thead className="bg-muted/50 text-left">
            <tr>
              <th className="p-2 font-medium">{title.replace(/^By /, "")}</th>
              <th className="p-2 text-right font-medium">Impressions</th>
              <th className="p-2 text-right font-medium">Clicks</th>
              <th className="p-2 text-right font-medium">CTR</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((row) => (
              <tr key={row.key} className="border-t border-border">
                <td className="p-2">{label ? label(row.key) : row.key}</td>
                <td className="p-2 text-right tabular-nums">{count(row.impressions)}</td>
                <td className="p-2 text-right tabular-nums">{count(row.clicks)}</td>
                <td className="p-2 text-right tabular-nums">{pct(row.ctrPercent)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}

function ReportView({ report, exportHref }: { report: CampaignReport; exportHref: string }) {
  const stats: Array<{ label: string; value: string }> = [
    { label: "Impressions", value: count(report.totals.impressions) },
    { label: "Clicks", value: count(report.totals.clicks) },
    { label: "CTR", value: pct(report.totals.ctrPercent) },
    { label: "Sponsored article views", value: count(report.totals.articleViews) },
    { label: "Unique readers", value: count(report.totals.uniqueArticleReaders) },
    { label: "Delivered against booking", value: pct(report.delivery.deliveredPercent) },
  ];

  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h2 className="heading-md">{report.campaignId}</h2>
          <p className="body-sm text-muted-foreground">
            {report.sponsorNames.join(", ") || "No sponsor recorded"} · days counted in{" "}
            {report.timeZone}
            {report.firstEventAt && report.lastEventAt
              ? ` · events from ${formatDate(report.firstEventAt)} to ${formatDate(report.lastEventAt)}`
              : ""}
          </p>
        </div>
        <a href={exportHref} className={buttonVariants({ variant: "outline", size: "sm" })}>
          Download CSV
        </a>
      </div>

      {report.totals.impressions === 0 && report.totals.clicks === 0 ? (
        <p className="body-sm rounded-xl border border-border p-4 text-muted-foreground">
          No events were recorded for this campaign in the chosen period.
        </p>
      ) : null}

      <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
        {stats.map((stat) => (
          <Card key={stat.label}>
            <CardContent className="p-4">
              <p className="body-sm text-muted-foreground">{stat.label}</p>
              <p className="heading-md tabular-nums">{stat.value}</p>
            </CardContent>
          </Card>
        ))}
      </div>

      {report.delivery.bookedImpressions != null ? (
        <p className="body-sm">
          Booked {count(report.delivery.bookedImpressions)} impressions;{" "}
          {count(report.delivery.remainingImpressions)} still to deliver.
        </p>
      ) : null}

      <BreakdownTable
        title="By placement"
        rows={report.byPlacement}
        label={(k) => PLACEMENT_LABEL[k] ?? k}
      />
      <BreakdownTable title="By edition" rows={report.byEdition} label={(k) => k.toUpperCase()} />
      <BreakdownTable title="By section" rows={report.byVertical} />
      <BreakdownTable title="By day" rows={report.byDay.map((d) => ({ ...d, key: d.date }))} />

      <section className="flex flex-col gap-2">
        <h2 className="heading-sm">Not available in this report</h2>
        <ul className="body-sm list-disc pl-5 text-muted-foreground">
          {report.unavailable.map((item) => (
            <li key={item.metric}>
              <span className="font-medium text-foreground">{item.metric}:</span> {item.reason}
            </li>
          ))}
        </ul>
      </section>
    </div>
  );
}

/**
 * Admin-gated advertiser campaign report (NOA-183). Built only from
 * recorded NOA-142 campaign events and first-party page views.
 */
export default async function CampaignReportsPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  await requireAdmin("/account/admin/campaigns");
  const params = await searchParams;
  const query = parseCampaignReportParams(params);

  let report: CampaignReport | null = null;
  let problem: string | null = null;
  if (query) {
    try {
      report = await loadCampaignReport(query);
    } catch (error) {
      problem =
        error instanceof CampaignReportTooLargeError ||
        (error instanceof Error && /start date/.test(error.message))
          ? error.message
          : "The report could not be built. Try again in a minute.";
    }
  }

  const exportParams = new URLSearchParams();
  if (query) {
    exportParams.set("campaign", query.campaignId);
    if (query.from) exportParams.set("from", query.from);
    if (query.to) exportParams.set("to", query.to);
    if (query.bookedImpressions) exportParams.set("booked", String(query.bookedImpressions));
  }

  return (
    <div className="flex flex-col gap-6">
      <div>
        <h1 className="heading-lg">Campaign reports</h1>
        <p className="body-sm mt-1 text-muted-foreground">
          Performance for one advertiser campaign, from recorded impressions, clicks and page views.
        </p>
      </div>

      <form
        method="get"
        className="grid gap-3 rounded-xl border border-border p-4 sm:grid-cols-5 sm:items-end"
      >
        <label className="flex flex-col gap-1 sm:col-span-2">
          <span className="body-sm">Campaign ID</span>
          <Input name="campaign" required maxLength={120} defaultValue={query?.campaignId ?? ""} />
        </label>
        <label className="flex flex-col gap-1">
          <span className="body-sm">From</span>
          <Input type="date" name="from" defaultValue={query?.from ?? ""} />
        </label>
        <label className="flex flex-col gap-1">
          <span className="body-sm">To</span>
          <Input type="date" name="to" defaultValue={query?.to ?? ""} />
        </label>
        <label className="flex flex-col gap-1">
          <span className="body-sm">Booked impressions</span>
          <Input
            type="number"
            name="booked"
            min={1}
            inputMode="numeric"
            defaultValue={query?.bookedImpressions ?? ""}
          />
        </label>
        <button type="submit" className={buttonVariants({ size: "sm" })}>
          Build report
        </button>
      </form>

      {problem ? (
        <p className="body-sm rounded-xl border border-destructive/40 bg-destructive/5 p-4 text-destructive">
          {problem}
        </p>
      ) : null}
      {report ? (
        <ReportView report={report} exportHref={`/api/admin/campaign-report?${exportParams}`} />
      ) : null}
    </div>
  );
}
