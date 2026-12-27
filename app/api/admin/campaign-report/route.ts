import { NextResponse, type NextRequest } from "next/server";

import { isAdmin } from "@/lib/auth/admin";
import { getUser } from "@/lib/auth/session";
import { campaignReportToCsv, parseCampaignReportParams } from "@/lib/commercial/campaign-report";
import {
  CampaignReportTooLargeError,
  loadCampaignReport,
} from "@/lib/commercial/campaign-report-data";
import { createLogger } from "@/lib/log";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const log = createLogger("api:admin:campaign-report");

/**
 * GET /api/admin/campaign-report?campaign=ID&from=YYYY-MM-DD&to=YYYY-MM-DD&booked=N
 *
 * CSV export of one advertiser campaign (NOA-183). Admins only: anyone else
 * gets a 404 so the endpoint isn't advertised, matching the admin pages.
 */
export async function GET(request: NextRequest) {
  const user = await getUser();
  if (!user || !(await isAdmin(user.id))) {
    return new NextResponse(null, { status: 404 });
  }

  const query = parseCampaignReportParams(request.nextUrl.searchParams);
  if (!query) {
    return NextResponse.json({ error: "A campaign id is required" }, { status: 400 });
  }

  try {
    const report = await loadCampaignReport(query);
    const safeName = query.campaignId.replace(/[^a-zA-Z0-9_-]+/g, "-").slice(0, 60) || "campaign";
    return new NextResponse(campaignReportToCsv(report), {
      status: 200,
      headers: {
        "content-type": "text/csv; charset=utf-8",
        "content-disposition": `attachment; filename="newsonafrica-${safeName}-report.csv"`,
        "cache-control": "private, no-store",
      },
    });
  } catch (error) {
    if (error instanceof CampaignReportTooLargeError) {
      return NextResponse.json({ error: error.message }, { status: 413 });
    }
    if (error instanceof Error && /start date/.test(error.message)) {
      return NextResponse.json({ error: error.message }, { status: 400 });
    }
    log.error("Campaign report export failed", { err: error });
    return NextResponse.json({ error: "The report could not be built" }, { status: 500 });
  }
}
