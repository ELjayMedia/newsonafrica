import "server-only";

import { createAdminClient } from "@/lib/supabase/admin";

import {
  maskPhone,
  MAX_RECORDS,
  samePhone,
  withinLookback,
  type SupportLookupInput,
  type SupportLookupPerson,
  type SupportLookupRecord,
  type SupportLookupResult,
} from "./lookup-core";

// NOA-212 — read-only lookup for the support panel (AGENCY-147): the reader's
// account, paid subscription and newsletter status, and any advertising
// enquiries, from the last 12 months. Service-role reads only; no card or
// account numbers.

export async function lookupSupport(input: SupportLookupInput): Promise<SupportLookupResult> {
  const db = createAdminClient();
  const records: SupportLookupRecord[] = [];
  let person: SupportLookupPerson | null = null;

  if (input.email) {
    const [profiles, newsletter] = await Promise.all([
      db.from("profiles").select("id, full_name, username, email").ilike("email", input.email).limit(5),
      db
        .from("newsletter_subscribers")
        .select("id, email, status, edition_code, created_at, confirmed_at, unsubscribed_at")
        .ilike("email", input.email)
        .limit(5),
    ]);
    if (profiles.error || newsletter.error) throw new Error("support_lookup_unavailable");

    const profile = (profiles.data ?? []).find((p) => p.email?.toLowerCase() === input.email) ?? null;
    if (profile) {
      person = {
        name: profile.full_name || profile.username || profile.email || "Reader",
        email: profile.email,
        phone_masked: null,
        admin_url: null,
      };
      const subs = await db
        .from("subscriptions")
        .select("id, plan, status, start_date, end_date, renewal_date, payment_provider, created_at")
        .eq("user_id", profile.id)
        .order("created_at", { ascending: false })
        .limit(10);
      if (subs.error) throw new Error("support_lookup_unavailable");
      for (const s of subs.data ?? []) {
        if (!withinLookback(s.created_at) && s.status !== "active") continue;
        records.push({
          kind: "subscription",
          ref: `SUB-${s.id.slice(0, 8).toUpperCase()}`,
          title: `NewsOnAfrica ${s.plan}`,
          date: s.end_date ?? s.renewal_date,
          date_label: s.end_date ? "Ends" : "Renews",
          item_count: 1,
          amount_cents: null,
          currency: "SZL",
          rail: s.payment_provider || null,
          payment_status: s.status,
          refund_status: "none",
          created_at: s.created_at,
          admin_url: null,
        });
      }
    }

    for (const n of (newsletter.data ?? []).filter((row) => row.email.toLowerCase() === input.email)) {
      records.push({
        kind: "newsletter",
        ref: `NL-${n.id.slice(0, 8).toUpperCase()}`,
        title: `Newsletter${n.edition_code ? ` (${n.edition_code})` : ""}`,
        date: n.unsubscribed_at ?? n.confirmed_at ?? n.created_at,
        date_label: n.unsubscribed_at ? "Unsubscribed" : n.confirmed_at ? "Confirmed" : "Signed up",
        item_count: 1,
        amount_cents: null,
        currency: "SZL",
        rail: null,
        payment_status: n.status,
        refund_status: "none",
        created_at: n.created_at,
        admin_url: null,
      });
    }
  }

  if (input.email || input.phoneDigits) {
    const since = new Date(Date.now() - 365 * 86_400_000).toISOString();
    const query = db
      .from("commercial_enquiries")
      .select("id, created_at, status, organisation, contact_name, email, phone, market, budget_range")
      .gte("created_at", since)
      .order("created_at", { ascending: false })
      .limit(input.email ? 10 : 200);
    const enquiries = input.email ? await query.ilike("email", input.email) : await query.not("phone", "is", null);
    if (enquiries.error) throw new Error("support_lookup_unavailable");
    const matches = (enquiries.data ?? []).filter((e) =>
      input.email ? e.email.toLowerCase() === input.email : samePhone(e.phone, input.phoneDigits),
    );
    for (const e of matches) {
      person ??= {
        name: e.contact_name,
        email: e.email,
        phone_masked: maskPhone(e.phone),
        admin_url: null,
      };
      records.push({
        kind: "advertiser_enquiry",
        ref: `ENQ-${e.id.slice(0, 8).toUpperCase()}`,
        title: `Advertising enquiry: ${e.organisation} (${e.market})`,
        date: e.created_at,
        date_label: "Enquired",
        item_count: 1,
        amount_cents: null,
        currency: "SZL",
        rail: null,
        payment_status: e.status,
        refund_status: "none",
        created_at: e.created_at,
        admin_url: null,
      });
    }
  }

  const truncated = records.length > MAX_RECORDS;
  return {
    business: "newsonafrica",
    matched: Boolean(person || records.length),
    person,
    records: records.slice(0, MAX_RECORDS),
    truncated,
  };
}
