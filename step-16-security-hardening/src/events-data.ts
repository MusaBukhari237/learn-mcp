import type { CompanySql, Sql } from "./db";
import { decodeCursor, encodeCursor, type EventCursor, type EventName, type EventOccurrence } from "./events-contracts";
import type { TenantEnvelope } from "./tenant";

// The company's event stream, kept in the event_outbox table. Every query runs in a tenant transaction,
// so row-level security keeps it to one company, and each one also filters on org_id.

/** The longest a client can replay. An older cursor gets `truncated: true` and a fresh start. */
export const replayCeilingMs = 7 * 24 * 60 * 60 * 1000;
export const pollIntervalMs = 15_000;

/**
 * Rows from a transaction that has not finished are invisible to a poll: the row's transaction number must be
 * below the oldest transaction still running. Rows then become visible in (txid, seq) order, and never behind a
 * cursor that has already passed them, however long a slower transaction takes to commit.
 */
const settled = "o.txid < (pg_snapshot_xmin(pg_current_snapshot())::text)::bigint";

interface OutboxRow {
  eventId: string; name: EventName; occurredAt: string; data: Record<string, unknown>; txid: string; seq: string;
}
const columns = `o.event_id AS "eventId", o.name, to_char(o.occurred_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS "occurredAt",
  o.data, o.txid::text, o.seq::text`;

const toOccurrence = (row: OutboxRow): EventOccurrence => ({
  eventId: row.eventId, name: row.name, timestamp: row.occurredAt, data: row.data,
  cursor: encodeCursor({ txid: row.txid, seq: row.seq }),
});

// ---- writing: inside the transaction of the change itself ---------------------------------------------------------

interface SavedOrder { orderId: string; customerId: string; orderedOn: string; totalCents: string }

async function append(sql: Sql, orgId: string, envelope: Pick<TenantEnvelope, "userId" | "requestId">, name: EventName, dedupeKey: string, data: object) {
  await sql.query(`
    INSERT INTO event_outbox (org_id, event_id, name, data, user_id, request_id, dedupe_key)
    VALUES ($1, $2, $3, $4::jsonb, $5, $6, $7) ON CONFLICT (org_id, dedupe_key) DO NOTHING
  `, [orgId, crypto.randomUUID(), name, JSON.stringify(data), envelope.userId, envelope.requestId, dedupeKey]);
}

/**
 * Called by every path that saves an order, in the same transaction. If the transaction rolls back, so do the events.
 * Also announces the first order that takes the month's sales to the company's target.
 */
export async function emitOrderEvents(sql: Sql, orgId: string, envelope: TenantEnvelope, order: SavedOrder) {
  const customer = await sql.query<{ name: string }>("SELECT name FROM customers WHERE org_id = $1 AND customer_id = $2", [orgId, order.customerId]);
  await append(sql, orgId, envelope, "order.created", `order:${order.orderId}`, {
    orderId: order.orderId, totalMinor: order.totalCents, customerName: customer.rows[0]?.name ?? order.customerId, orderedOn: order.orderedOn,
  });

  const target = await sql.query<{ target: string | null }>("SELECT monthly_target_cents::text AS target FROM company_playbooks WHERE org_id = $1", [orgId]);
  const thresholdMinor = target.rows[0]?.target;
  if (!thresholdMinor || thresholdMinor === "0") return;
  const month = order.orderedOn.slice(0, 7);
  const sales = await sql.query<{ total: string }>(`
    SELECT COALESCE(sum(i.quantity::bigint * i.unit_price_cents), 0)::text AS total
    FROM orders o JOIN order_items i ON i.org_id = o.org_id AND i.order_id = o.order_id
    WHERE o.org_id = $1 AND o.ordered_on >= $2::date AND o.ordered_on < ($2::date + interval '1 month')
  `, [orgId, `${month}-01`]);
  const totalMinor = sales.rows[0]?.total ?? "0";
  // Not "this order crossed it": two orders at the same moment may each see only their own part, so the rule is
  // "the month is at or over the target", and the unique key makes it one event for each month and target.
  if (BigInt(totalMinor) >= BigInt(thresholdMinor)) {
    await append(sql, orgId, envelope, "sales.threshold_reached", `threshold:${month}:${thresholdMinor}`, { month, totalMinor, thresholdMinor });
  }
}

// ---- reading ------------------------------------------------------------------------------------------------------

async function newestPosition(sql: Sql, orgId: string): Promise<EventCursor> {
  const { rows } = await sql.query<{ txid: string; seq: string }>(
    `SELECT o.txid::text, o.seq::text FROM event_outbox o WHERE o.org_id = $1 AND ${settled} ORDER BY o.txid DESC, o.seq DESC LIMIT 1`, [orgId]);
  return rows[0] ?? { txid: "0", seq: "0" };
}

export interface PollResult { events: EventOccurrence[]; cursor: string; truncated: boolean; hasMore: boolean; nextPollMs: number }

/**
 * Events after a cursor, oldest first. A null cursor means "from now": no events, and a cursor for later.
 * The cursor of an answer moves up to the newest settled event even when nothing matched, so a quiet client's
 * cursor never falls behind the replay ceiling.
 */
export async function pollEvents(
  sql: Sql, orgId: string, input: { name?: EventName | undefined; cursor: EventCursor | null; maxEvents: number; maxAgeMs?: number | undefined },
): Promise<PollResult> {
  if (!input.cursor) {
    return { events: [], cursor: encodeCursor(await newestPosition(sql, orgId)), truncated: false, hasMore: false, nextPollMs: pollIntervalMs };
  }
  const floorMs = Math.min(input.maxAgeMs ?? replayCeilingMs, replayCeilingMs);
  const after = [input.cursor.txid, input.cursor.seq];
  const { rows } = await sql.query<OutboxRow & Record<string, unknown>>(`
    SELECT ${columns} FROM event_outbox o
    WHERE o.org_id = $1 AND ($2::text IS NULL OR o.name = $2) AND (o.txid, o.seq) > ($3::bigint, $4::bigint) AND ${settled}
      AND o.occurred_at >= now() - ($5::bigint * interval '1 millisecond')
    ORDER BY o.txid, o.seq LIMIT $6
  `, [orgId, input.name ?? null, ...after, floorMs, input.maxEvents + 1]);
  const hasMore = rows.length > input.maxEvents;
  const page = rows.slice(0, input.maxEvents);
  // Did the floor skip anything the client had not seen? Then it must be told.
  const skipped = await sql.query<{ n: number }>(`
    SELECT count(*)::int AS n FROM event_outbox o
    WHERE o.org_id = $1 AND ($2::text IS NULL OR o.name = $2) AND (o.txid, o.seq) > ($3::bigint, $4::bigint) AND ${settled}
      AND o.occurred_at < now() - ($5::bigint * interval '1 millisecond')
  `, [orgId, input.name ?? null, ...after, floorMs]);
  const cursor = hasMore && page.length > 0
    ? { txid: page[page.length - 1]!.txid, seq: page[page.length - 1]!.seq }
    : maxPosition(input.cursor, await newestPosition(sql, orgId));
  return {
    events: page.map(toOccurrence), cursor: encodeCursor(cursor), truncated: (skipped.rows[0]?.n ?? 0) > 0, hasMore, nextPollMs: pollIntervalMs,
  };
}

const maxPosition = (a: EventCursor, b: EventCursor) => (BigInt(a.txid) > BigInt(b.txid) || (a.txid === b.txid && BigInt(a.seq) >= BigInt(b.seq))) ? a : b;

/** The newest events, for a client without the extension. Newest first, so the first line is the news. */
export async function recentEvents(sql: Sql, orgId: string, input: { name?: EventName | undefined; limit: number }) {
  const { rows } = await sql.query<OutboxRow & Record<string, unknown>>(`
    SELECT ${columns} FROM event_outbox o
    WHERE o.org_id = $1 AND ($2::text IS NULL OR o.name = $2) AND ${settled} AND o.occurred_at >= now() - ($3::bigint * interval '1 millisecond')
    ORDER BY o.txid DESC, o.seq DESC LIMIT $4
  `, [orgId, input.name ?? null, replayCeilingMs, input.limit]);
  return { events: rows.map(toOccurrence), cursor: encodeCursor(await newestPosition(sql, orgId)) };
}

/** One event of this company, for delivery. Null when it is not there (or not this company's: row-level security sees to that). */
export async function loadEvent(withCompany: CompanySql, eventId: string) {
  return withCompany(async (sql, orgId) => {
    const { rows } = await sql.query<OutboxRow & Record<string, unknown>>(
      `SELECT ${columns} FROM event_outbox o WHERE o.org_id = $1 AND o.event_id = $2`, [orgId, eventId]);
    return rows[0] ? toOccurrence(rows[0]) : null;
  });
}

/** Parses a client's cursor. Null for null, and a failure for anything this server did not issue. */
export function readCursor(value: string | null | undefined): EventCursor | null | "invalid" {
  if (value === null || value === undefined) return null;
  return decodeCursor(value) ?? "invalid";
}

// ---- publishing ---------------------------------------------------------------------------------------------------

export interface OutboxEvent { eventId: string; name: EventName; occurredAt: string; userId: string; requestId: string }

/**
 * Claims the events nobody has published yet, hands them to `publish`, and marks them published, all in one
 * transaction. If publishing fails, nothing is marked and the next call tries again. Two publishers at the same
 * moment take different rows (SKIP LOCKED). Delivery is at least once, so a consumer must tolerate a repeat.
 */
export async function publishOutbox(withCompany: CompanySql, publish: (events: OutboxEvent[], orgId: string) => Promise<void>, limit = 100) {
  return withCompany(async (sql, orgId) => {
    const { rows } = await sql.query<OutboxEvent & Record<string, unknown>>(`
      SELECT o.event_id AS "eventId", o.name, to_char(o.occurred_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS "occurredAt",
        o.user_id AS "userId", o.request_id AS "requestId"
      FROM event_outbox o WHERE o.org_id = $1 AND o.published_at IS NULL AND ${settled}
      ORDER BY o.txid, o.seq LIMIT $2 FOR UPDATE SKIP LOCKED
    `, [orgId, limit]);
    if (rows.length === 0) return 0;
    await publish(rows, orgId);
    await sql.query("UPDATE event_outbox SET published_at = now() WHERE org_id = $1 AND event_id = ANY($2::uuid[])", [orgId, rows.map((row) => row.eventId)]);
    return rows.length;
  });
}
