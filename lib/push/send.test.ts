/**
 * NOA-221 / NOA-222 / NOA-223: the breaking-news fanout against an in-memory
 * stand-in for the Supabase tables and a fake push service.
 */
import { describe, expect, it } from "vitest";

import { CLAIM_LEASE_MS, sendBreakingNews, type BreakingSendDeps } from "@/lib/push/send";

type Row = Record<string, unknown>;
type DbError = { message: string; code?: string };
type Op = "select" | "insert" | "upsert" | "update" | "delete";
type Call = { table: string; op: Op; filters: string[] };

const CONFIG = { publicKey: "public", privateKey: "private", subject: "mailto:newsroom@example.com" };
const STORY = { editionCode: "sz", wpPostId: 42, slug: "big-story" };

function subscriberId(n: number): string {
  return `sub-${String(n).padStart(5, "0")}`;
}

/** Just enough of the PostgREST query builder for lib/push/send.ts. */
function createFakeDb(options: { failWhen?: (call: Call, index: number) => DbError | null } = {}) {
  const tables: Record<string, Row[]> = {
    content_index: [],
    push_subscriptions: [],
    push_notifications_sent: [],
    push_notification_deliveries: [],
  };
  const calls: Call[] = [];
  let sequence = 0;

  function from(table: string) {
    let op: Op = "select";
    let payload: unknown;
    let returning = false;
    let mode: "many" | "single" | "maybe" = "many";
    let limit: number | undefined;
    let orderBy: string | undefined;
    let ignoreDuplicates = false;
    const filters: ((row: Row) => boolean)[] = [];
    const filterText: string[] = [];

    const builder = {
      select() {
        if (op !== "select") returning = true;
        return builder;
      },
      insert(value: unknown) {
        op = "insert";
        payload = value;
        return builder;
      },
      upsert(value: unknown, opts?: { ignoreDuplicates?: boolean }) {
        op = "upsert";
        payload = value;
        ignoreDuplicates = Boolean(opts?.ignoreDuplicates);
        return builder;
      },
      update(value: unknown) {
        op = "update";
        payload = value;
        return builder;
      },
      delete() {
        op = "delete";
        return builder;
      },
      eq(column: string, value: unknown) {
        filters.push((row) => row[column] === value);
        filterText.push(`${column}=${String(value)}`);
        return builder;
      },
      in(column: string, values: unknown[]) {
        filters.push((row) => values.includes(row[column]));
        filterText.push(`${column} in ${values.length}`);
        return builder;
      },
      gt(column: string, value: string) {
        filters.push((row) => String(row[column]) > value);
        filterText.push(`${column}>${value}`);
        return builder;
      },
      or(expression: string) {
        const parts = expression.split(",").map((part) => {
          const [column, operator, value] = part.split(".");
          return (row: Row) => (operator === "is" ? row[column!] === null : row[column!] === value);
        });
        filters.push((row) => parts.some((test) => test(row)));
        filterText.push(`or(${expression})`);
        return builder;
      },
      order(column: string) {
        orderBy = column;
        return builder;
      },
      limit(count: number) {
        limit = count;
        return builder;
      },
      single() {
        mode = "single";
        return builder;
      },
      maybeSingle() {
        mode = "maybe";
        return builder;
      },
      then(resolve: (value: { data: unknown; error: DbError | null }) => unknown, reject?: (reason: unknown) => unknown) {
        try {
          return Promise.resolve(resolve(run()));
        } catch (error) {
          return reject ? Promise.resolve(reject(error)) : Promise.reject(error);
        }
      },
    };

    function result(rows: Row[]): { data: unknown; error: DbError | null } {
      if (mode === "single") {
        return rows.length === 1 ? { data: rows[0], error: null } : { data: null, error: { message: "not one row" } };
      }
      if (mode === "maybe") return { data: rows[0] ?? null, error: null };
      return { data: rows, error: null };
    }

    function run(): { data: unknown; error: DbError | null } {
      const call = { table, op, filters: filterText };
      calls.push(call);
      const injected = options.failWhen?.(call, calls.length - 1);
      if (injected) return { data: null, error: injected };

      const rows = tables[table]!;
      const matches = () => rows.filter((row) => filters.every((test) => test(row)));

      if (op === "select") {
        let found = matches();
        if (orderBy) found = [...found].sort((a, b) => (String(a[orderBy!]) < String(b[orderBy!]) ? -1 : 1));
        if (limit !== undefined) found = found.slice(0, limit);
        return result(found.map((row) => ({ ...row })));
      }
      if (op === "insert" || op === "upsert") {
        const inserted: Row[] = [];
        for (const value of Array.isArray(payload) ? payload : [payload]) {
          const row = { ...(value as Row) };
          if (table === "push_notifications_sent") {
            if (rows.some((r) => r.edition_code === row.edition_code && r.wp_post_id === row.wp_post_id)) {
              return { data: null, error: { message: "duplicate key", code: "23505" } };
            }
            Object.assign(row, { id: `notification-${++sequence}`, attempts: 1, ...(value as Row) });
          }
          if (table === "push_notification_deliveries") {
            const duplicate = rows.some(
              (r) => r.notification_id === row.notification_id && r.subscription_id === row.subscription_id,
            );
            if (duplicate && ignoreDuplicates) continue;
            if (duplicate) return { data: null, error: { message: "duplicate key", code: "23505" } };
          }
          rows.push(row);
          inserted.push(row);
        }
        return returning ? result(inserted.map((row) => ({ ...row }))) : { data: null, error: null };
      }
      if (op === "update") {
        const found = matches();
        for (const row of found) Object.assign(row, payload as Row);
        return returning ? result(found.map((row) => ({ ...row }))) : { data: null, error: null };
      }
      const doomed = new Set(matches());
      tables[table] = rows.filter((row) => !doomed.has(row));
      return { data: null, error: null };
    }

    return builder;
  }

  return { tables, calls, client: { from } };
}

/** A push service that answers per endpoint: delivered, or an HTTP status code. */
function createFakePush(answer: (endpoint: string) => number | "ok" = () => "ok") {
  const sent: string[] = [];
  return {
    sent,
    setVapidDetails() {},
    async sendNotification(subscription: { endpoint: string }) {
      sent.push(subscription.endpoint);
      const outcome = answer(subscription.endpoint);
      if (outcome === "ok") return { statusCode: 201, body: "", headers: {} };
      throw Object.assign(new Error(`push ${outcome}`), { statusCode: outcome });
    },
  };
}

function seedSubscribers(db: ReturnType<typeof createFakeDb>, count: number, edition: string | null = "sz") {
  for (let n = 0; n < count; n++) {
    db.tables.push_subscriptions!.push({
      id: subscriberId(n),
      // Equal timestamps on purpose: ordering must not depend on created_at.
      created_at: "2027-01-01T00:00:00Z",
      endpoint: `https://fcm.googleapis.com/fcm/send/${subscriberId(n)}`,
      p256dh: "B".repeat(87),
      auth: "a".repeat(22),
      edition_code: edition,
      failure_count: 0,
    });
  }
}

function deps(db: ReturnType<typeof createFakeDb>, push: ReturnType<typeof createFakePush>, now?: () => Date) {
  return { db: db.client, push, config: CONFIG, ...(now ? { now } : {}) } as unknown as BreakingSendDeps;
}

function storyRow(db: ReturnType<typeof createFakeDb>) {
  return db.tables.push_notifications_sent![0]!;
}

describe("sendBreakingNews", () => {
  it("does nothing when push is not configured", async () => {
    const db = createFakeDb();
    const push = createFakePush();
    const result = await sendBreakingNews(STORY, { ...deps(db, push), config: null });
    expect(result).toEqual({ sent: false, reason: "not_configured" });
    expect(db.calls).toHaveLength(0);
  });

  it("reaches every remaining subscriber across pages after expired endpoints are removed (NOA-223)", async () => {
    const db = createFakeDb();
    seedSubscribers(db, 1203);
    const gone = new Set(Array.from({ length: 10 }, (_, n) => `https://fcm.googleapis.com/fcm/send/${subscriberId(n)}`));
    const push = createFakePush((endpoint) => (gone.has(endpoint) ? 410 : "ok"));

    const result = await sendBreakingNews(STORY, deps(db, push));

    expect(result).toMatchObject({ sent: true, recipients: 1203, delivered: 1193, removed: 10, failed: 0, skipped: 0 });
    expect(push.sent).toHaveLength(1203);
    expect(new Set(push.sent).size).toBe(1203);
    expect(db.tables.push_subscriptions).toHaveLength(1193);
    expect(db.tables.push_notification_deliveries).toHaveLength(1193);
    expect(storyRow(db)).toMatchObject({ status: "sent", recipients: 1203, delivered: 1193, removed: 10 });
  });

  it("sends to the story's edition and to all-edition subscribers only", async () => {
    const db = createFakeDb();
    seedSubscribers(db, 2, "sz");
    db.tables.push_subscriptions!.push(
      { ...db.tables.push_subscriptions![0]!, id: "sub-za", endpoint: "https://fcm.googleapis.com/fcm/send/za", edition_code: "za" },
      { ...db.tables.push_subscriptions![0]!, id: "sub-all", endpoint: "https://fcm.googleapis.com/fcm/send/all", edition_code: null },
    );
    const push = createFakePush();

    const result = await sendBreakingNews(STORY, deps(db, push));

    expect(result).toMatchObject({ sent: true, recipients: 3, delivered: 3 });
    expect(push.sent).not.toContain("https://fcm.googleapis.com/fcm/send/za");
  });

  it("never pushes the same story twice once it is sent", async () => {
    const db = createFakeDb();
    seedSubscribers(db, 3);
    const push = createFakePush();
    await sendBreakingNews(STORY, deps(db, push));

    const again = await sendBreakingNews(STORY, deps(db, push));

    expect(again).toEqual({ sent: false, reason: "already_sent" });
    expect(push.sent).toHaveLength(3);
  });

  it("resumes a run that failed halfway and skips people already alerted (NOA-221)", async () => {
    let failSecondPage = true;
    let subscriberReads = 0;
    const db = createFakeDb({
      failWhen: (call) => {
        if (call.table !== "push_subscriptions" || call.op !== "select") return null;
        subscriberReads += 1;
        return failSecondPage && subscriberReads === 2 ? { message: "connection reset" } : null;
      },
    });
    seedSubscribers(db, 700);
    const push = createFakePush();

    const first = await sendBreakingNews(STORY, deps(db, push));
    expect(first).toEqual({ sent: false, reason: "error", error: "connection reset" });
    expect(push.sent).toHaveLength(500);
    expect(storyRow(db)).toMatchObject({ status: "failed", last_error: "connection reset", delivered: 500 });

    failSecondPage = false;
    const second = await sendBreakingNews(STORY, deps(db, push));

    expect(second).toMatchObject({ sent: true, resumed: true, recipients: 700, delivered: 700, failed: 0 });
    expect(push.sent).toHaveLength(700);
    expect(new Set(push.sent).size).toBe(700);
    expect(storyRow(db)).toMatchObject({ status: "sent", attempts: 2, last_error: null });
  });

  it("keeps the story retryable when the claim succeeds but nothing can be read (NOA-221)", async () => {
    let broken = true;
    const db = createFakeDb({
      failWhen: (call) => (broken && call.table === "push_subscriptions" ? { message: "database unavailable" } : null),
    });
    seedSubscribers(db, 2);
    const push = createFakePush();

    expect(await sendBreakingNews(STORY, deps(db, push))).toMatchObject({ sent: false, reason: "error" });
    expect(storyRow(db)).toMatchObject({ status: "failed" });

    broken = false;
    expect(await sendBreakingNews(STORY, deps(db, push))).toMatchObject({ sent: true, delivered: 2, resumed: true });
  });

  it("retries only the deliveries that failed for a temporary reason", async () => {
    const db = createFakeDb();
    seedSubscribers(db, 4);
    const flaky = `https://fcm.googleapis.com/fcm/send/${subscriberId(2)}`;
    let serviceDown = true;
    const push = createFakePush((endpoint) => (endpoint === flaky && serviceDown ? 503 : "ok"));

    const first = await sendBreakingNews(STORY, deps(db, push));
    expect(first).toMatchObject({ sent: true, delivered: 3, failed: 1, removed: 0 });
    expect(storyRow(db)).toMatchObject({ status: "failed", failed: 1 });
    expect(String(storyRow(db).last_error)).toContain("503");

    serviceDown = false;
    const second = await sendBreakingNews(STORY, deps(db, push));
    expect(second).toMatchObject({ sent: true, delivered: 4, failed: 0, resumed: true });
    expect(push.sent.filter((endpoint) => endpoint === flaky)).toHaveLength(2);
    expect(push.sent).toHaveLength(5);
    expect(storyRow(db)).toMatchObject({ status: "sent" });
  });

  it("leaves a running send alone, and takes over one whose lease ran out", async () => {
    const db = createFakeDb();
    seedSubscribers(db, 2);
    const start = new Date("2027-01-02T08:00:00Z");
    db.tables.push_notifications_sent!.push({
      id: "notification-running",
      edition_code: "sz",
      wp_post_id: 42,
      status: "pending",
      attempts: 1,
      claimed_at: start.toISOString(),
    });
    const push = createFakePush();

    const during = await sendBreakingNews(STORY, deps(db, push, () => new Date(start.getTime() + 60_000)));
    expect(during).toEqual({ sent: false, reason: "in_progress" });
    expect(push.sent).toHaveLength(0);

    const after = await sendBreakingNews(STORY, deps(db, push, () => new Date(start.getTime() + CLAIM_LEASE_MS + 1)));
    expect(after).toMatchObject({ sent: true, delivered: 2, resumed: true });
  });

  it("reports an error and stays retryable when deliveries can't be recorded", async () => {
    const db = createFakeDb({
      failWhen: (call) => (call.table === "push_notification_deliveries" && call.op === "upsert" ? { message: "disk full" } : null),
    });
    seedSubscribers(db, 2);
    const push = createFakePush();

    const result = await sendBreakingNews(STORY, deps(db, push));

    expect(result).toMatchObject({ sent: false, reason: "error" });
    expect(storyRow(db)).toMatchObject({ status: "failed" });
  });

  it("never calls stored endpoints that are not a known push service (NOA-222)", async () => {
    const db = createFakeDb();
    seedSubscribers(db, 1);
    const template = db.tables.push_subscriptions![0]!;
    db.tables.push_subscriptions!.push(
      { ...template, id: "sub-metadata", endpoint: "https://169.254.169.254/latest/meta-data" },
      { ...template, id: "sub-internal", endpoint: "https://internal.example.com/hook" },
    );
    const push = createFakePush();

    const result = await sendBreakingNews(STORY, deps(db, push));

    expect(result).toMatchObject({ sent: true, recipients: 3, delivered: 1, skipped: 2 });
    expect(push.sent).toEqual([`https://fcm.googleapis.com/fcm/send/${subscriberId(0)}`]);
  });
});
