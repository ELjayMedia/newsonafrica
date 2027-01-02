import { describe, expect, it } from "vitest";

import type { ResendResult } from "@/lib/newsletter/resend";
import {
  WEEKLY_DRAFT_LEASE_MS,
  createWeeklyDraftOnce,
  type WeeklyDraftBuild,
  type WeeklyDraftContent,
} from "@/lib/newsletter/weekly-run";

type Row = Record<string, unknown>;
type DbError = { message: string; code?: string };

/** Just enough of the PostgREST builder for newsletter_weekly_drafts. */
function createFakeDb(options: { failInsert?: DbError } = {}) {
  const rows: Row[] = [];
  function from() {
    let op: "select" | "insert" | "update" = "select";
    let payload: Row = {};
    let returning = false;
    const filters: [string, unknown][] = [];
    const builder = {
      insert(value: Row) {
        op = "insert";
        payload = value;
        return builder;
      },
      update(value: Row) {
        op = "update";
        payload = value;
        return builder;
      },
      select() {
        if (op !== "select") returning = true;
        return builder;
      },
      eq(column: string, value: unknown) {
        filters.push([column, value]);
        return builder;
      },
      maybeSingle() {
        return builder;
      },
      then(resolve: (value: { data: unknown; error: DbError | null }) => unknown) {
        return Promise.resolve(resolve(run()));
      },
    };
    function run(): { data: unknown; error: DbError | null } {
      const matches = rows.filter((row) => filters.every(([column, value]) => row[column] === value));
      if (op === "insert") {
        if (options.failInsert) return { data: null, error: options.failInsert };
        if (rows.some((row) => row.week_key === payload.week_key)) {
          return { data: null, error: { message: "duplicate key", code: "23505" } };
        }
        rows.push({ attempts: 1, broadcast_id: null, subject: null, ...payload });
        return { data: null, error: null };
      }
      if (op === "update") {
        for (const row of matches) Object.assign(row, payload);
        return { data: returning ? (matches[0] ? { ...matches[0] } : null) : null, error: null };
      }
      return { data: matches[0] ? { ...matches[0] } : null, error: null };
    }
    return builder;
  }
  return { rows, client: { from } };
}

const DRAFT: WeeklyDraftContent = { name: "Weekly brief 2027-W01", subject: "This week", html: "<p>h</p>", text: "t" };
const NOW = new Date("2027-01-07T05:00:00Z");

function run(
  db: ReturnType<typeof createFakeDb>,
  create: () => Promise<ResendResult>,
  extra: { now?: Date; regenerate?: boolean; build?: () => Promise<WeeklyDraftBuild> } = {},
) {
  return createWeeklyDraftOnce({
    db: db.client as never,
    weekKey: "2027-W01",
    now: extra.now ?? NOW,
    regenerate: extra.regenerate,
    build: extra.build ?? (async () => ({ ok: true, draft: DRAFT })),
    create,
  });
}

function counter(results: ResendResult[]) {
  let calls = 0;
  const create = async () => results[Math.min(calls++, results.length - 1)]!;
  return { create, calls: () => calls };
}

describe("createWeeklyDraftOnce (NOA-224)", () => {
  it("creates one draft and returns it again on a rerun in the same week", async () => {
    const db = createFakeDb();
    const resend = counter([{ ok: true, id: "b1" }]);

    expect(await run(db, resend.create)).toEqual({ kind: "created", weekKey: "2027-W01", broadcastId: "b1", subject: "This week" });
    expect(await run(db, resend.create)).toEqual({ kind: "existing", weekKey: "2027-W01", broadcastId: "b1", subject: "This week" });
    expect(resend.calls()).toBe(1);
    expect(db.rows[0]).toMatchObject({ status: "created", broadcast_id: "b1" });
  });

  it("refuses a second run while the first is still making the draft", async () => {
    const db = createFakeDb();
    db.rows.push({ week_key: "2027-W01", status: "pending", attempts: 1, claimed_at: NOW.toISOString() });
    const resend = counter([{ ok: true, id: "b1" }]);

    expect(await run(db, resend.create, { now: new Date(NOW.getTime() + 30_000) })).toEqual({
      kind: "busy",
      weekKey: "2027-W01",
      status: "pending",
    });
    expect(resend.calls()).toBe(0);

    const later = new Date(NOW.getTime() + WEEKLY_DRAFT_LEASE_MS + 1);
    expect(await run(db, resend.create, { now: later })).toMatchObject({ kind: "created", broadcastId: "b1" });
    expect(db.rows[0]).toMatchObject({ attempts: 2, status: "created" });
  });

  it("lets two runs at the same moment make only one draft", async () => {
    const db = createFakeDb();
    const resend = counter([{ ok: true, id: "b1" }]);

    const [a, b] = await Promise.all([run(db, resend.create), run(db, resend.create)]);

    expect([a.kind, b.kind].sort()).toEqual(["busy", "created"]);
    expect(resend.calls()).toBe(1);
  });

  it("tries again after Resend refused", async () => {
    const db = createFakeDb();
    const resend = counter([{ ok: false, error: "invalid from" }, { ok: true, id: "b2" }]);

    expect(await run(db, resend.create)).toMatchObject({ kind: "failed", stage: "resend" });
    expect(db.rows[0]).toMatchObject({ status: "failed", last_error: "invalid from" });
    expect(await run(db, resend.create)).toMatchObject({ kind: "created", broadcastId: "b2" });
  });

  it("holds reruns after a timeout until an editor asks to regenerate", async () => {
    const db = createFakeDb();
    const resend = counter([{ ok: false, error: "The operation was aborted due to timeout", uncertain: true }, { ok: true, id: "b3" }]);

    expect(await run(db, resend.create)).toMatchObject({ kind: "failed", stage: "resend" });
    expect(db.rows[0]).toMatchObject({ status: "uncertain" });
    expect(await run(db, resend.create)).toEqual({ kind: "busy", weekKey: "2027-W01", status: "uncertain" });
    expect(resend.calls()).toBe(1);

    expect(await run(db, resend.create, { regenerate: true })).toMatchObject({ kind: "created", broadcastId: "b3" });
  });

  it("makes a fresh draft only when regenerate is asked for", async () => {
    const db = createFakeDb();
    const resend = counter([{ ok: true, id: "b1" }, { ok: true, id: "b4" }]);
    await run(db, resend.create);

    expect(await run(db, resend.create, { regenerate: true })).toMatchObject({ kind: "created", broadcastId: "b4" });
    expect(db.rows[0]).toMatchObject({ broadcast_id: "b4", attempts: 2 });
  });

  it("reports a quiet week and lets a later run try again", async () => {
    const db = createFakeDb();
    const resend = counter([{ ok: true, id: "b5" }]);

    expect(await run(db, resend.create, { build: async () => ({ ok: false, reason: "no_stories" }) })).toEqual({
      kind: "no_stories",
      weekKey: "2027-W01",
    });
    expect(resend.calls()).toBe(0);
    expect(await run(db, resend.create)).toMatchObject({ kind: "created", broadcastId: "b5" });
  });

  it("reports the database being down instead of making a draft", async () => {
    const db = createFakeDb({ failInsert: { message: "connection refused" } });
    const resend = counter([{ ok: true, id: "b1" }]);

    expect(await run(db, resend.create)).toMatchObject({ kind: "failed", stage: "claim" });
    expect(resend.calls()).toBe(0);
  });
});
