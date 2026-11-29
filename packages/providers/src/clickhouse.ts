/**
 * ClickHouse persistence and query over HTTPS (port 8443) with plain SQL and zero client libraries.
 */
import type { Score } from "../../pipeline/src/score.ts";
import type { Filled, FilledItem } from "../../pipeline/src/types.ts";
import { loadEnv } from "./index.ts";

export type ClickHouseStatus =
  | { ok: true; url: string; user: string; password: string }
  | { ok: false; reason: string };

/**
 * Normalizes a ClickHouse URL ensuring port 8443 for HTTPS if omitted.
 */
export function normalizeClickHouseUrl(raw: string): string {
  const trimmed = raw.trim();
  const withProto = /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;
  const parsed = new URL(withProto);
  if (!parsed.port) {
    if (parsed.protocol === "https:") {
      parsed.port = "8443";
    } else if (parsed.protocol === "http:") {
      parsed.port = "8123";
    }
  }
  const cleanPath = parsed.pathname === "/" ? "" : parsed.pathname.replace(/\/$/, "");
  return `${parsed.protocol}//${parsed.hostname}${parsed.port ? `:${parsed.port}` : ""}${cleanPath}`;
}

/**
 * Reads .env via loadEnv() and checks ClickHouse configuration.
 */
export function clickhouseStatus(): ClickHouseStatus {
  loadEnv();
  const rawUrl = process.env.CLICKHOUSE_URL?.trim();
  const user = process.env.CLICKHOUSE_USER?.trim();
  const password = process.env.CLICKHOUSE_PASSWORD ?? "";

  if (!rawUrl) return { ok: false, reason: "No CLICKHOUSE_URL in .env." };
  if (!user) return { ok: false, reason: "No CLICKHOUSE_USER in .env." };
  if (!password) return { ok: false, reason: "No CLICKHOUSE_PASSWORD in .env." };

  try {
    const url = normalizeClickHouseUrl(rawUrl);
    return { ok: true, url, user, password };
  } catch (err) {
    return { ok: false, reason: `Invalid CLICKHOUSE_URL: ${(err as Error).message}` };
  }
}

/**
 * Safely escapes string literals for ClickHouse plain SQL.
 */
export function escapeSql(val: string): string {
  return val
    .replace(/\\/g, "\\\\")
    .replace(/'/g, "\\'")
    .replace(/\0/g, "\\0")
    .replace(/[\b]/g, "\\b")
    .replace(/\f/g, "\\f")
    .replace(/\n/g, "\\n")
    .replace(/\r/g, "\\r")
    .replace(/\t/g, "\\t");
}

/**
 * Sends a plain SQL query over HTTP(S) to ClickHouse.
 */
export async function queryClickHouse(sql: string, isRetry = false): Promise<string> {
  const status = clickhouseStatus();
  if (!status.ok) throw new Error(status.reason);

  try {
    const res = await fetch(status.url, {
      method: "POST",
      headers: {
        "X-ClickHouse-User": status.user,
        "X-ClickHouse-Key": status.password,
      },
      body: sql,
      signal: AbortSignal.timeout(35_000),
    });

    if (!res.ok) {
      if (!isRetry && res.status === 502) return queryClickHouse(sql, true);
      const errText = await res.text();
      throw new Error(`ClickHouse error (${res.status}): ${errText.trim()}`);
    }

    return await res.text();
  } catch (err: unknown) {
    if (!isRetry && (err as Error).name === "TimeoutError") {
      return queryClickHouse(sql, true);
    }
    throw err;
  }
}

/**
 * Executes a plain SQL statement against ClickHouse.
 */
export async function execClickHouse(sql: string): Promise<void> {
  await queryClickHouse(sql);
}

/**
 * Creates the required Jagro tables if they do not exist.
 */
export async function ensureClickHouseTables(): Promise<void> {
  const status = clickhouseStatus();
  if (!status.ok) return;

  const visitsTableSql =
    "CREATE TABLE IF NOT EXISTS jagro_visits (" +
    "visit_id String, " +
    "visit_date Date, " +
    "checklist String, " +
    "state String, " +
    "filled_count UInt32, " +
    "person_count UInt32, " +
    "conflict_count UInt32, " +
    "missing_count UInt32, " +
    "high_flags UInt32, " +
    "model_calls UInt32, " +
    "filled_json String, " +
    "updated_at DateTime DEFAULT now()" +
    ") ENGINE = ReplacingMergeTree(updated_at) " +
    "ORDER BY (visit_date, visit_id)";

  const evalsTableSql =
    "CREATE TABLE IF NOT EXISTS jagro_evals (" +
    "run_at DateTime DEFAULT now(), " +
    "report_json String" +
    ") ENGINE = MergeTree() " +
    "ORDER BY run_at";

  await execClickHouse(visitsTableSql);
  await execClickHouse(evalsTableSql);
  
  const eventsTableSql =
    "CREATE TABLE IF NOT EXISTS jagro_item_events (" +
    "visit_id String, " +
    "item_id String, " +
    "event_type String, " +
    "ts DateTime, " +
    "label String, " +
    "status String, " +
    "was_open UInt8, " +
    "value String, " +
    "from_status String, " +
    "from_value String, " +
    "to_value String, " +
    "phrase String" +
    ") ENGINE = MergeTree() " +
    "ORDER BY (visit_id, item_id, event_type, ts)";
  await execClickHouse(eventsTableSql);
}

const isOpen = (i: FilledItem) =>
  i.status !== "filled" && i.type !== "Signature" && !(i.type === "Freetext" && i.status === "missing");

/**
 * Saves a filled visit record to ClickHouse.
 */
export async function saveVisitToClickHouse(id: string, visitDate: string, filled: Filled): Promise<void> {
  const status = clickhouseStatus();
  if (!status.ok) return;

  const date = visitDate.includes("T") ? visitDate.split("T")[0] : visitDate;
  const checklist = filled.checklist ?? "";

  const items = (filled.order && filled.order.length > 0
    ? filled.order.map((k) => filled.items?.[k]).filter(Boolean)
    : Object.values(filled.items || {})
  ).filter((i) => i.type !== "Signature");

  const counts = { filled: 0, person: 0, conflict: 0, missing: 0 };
  for (const i of items) {
    if (i.status === "filled") counts.filled += 1;
    else if (i.status === "conflict") counts.conflict += 1;
    else if (i.status === "missing") counts.missing += 1;
    else counts.person += 1;
  }

  const high = (filled.flags || []).filter((f) => f.level === "high").length;
  const open = items.filter(isOpen).length;
  const state = high > 0 ? "High flag" : open > 0 ? "Needs review" : "Ready to plan";
  const modelCalls = filled.usage?.model_calls ?? 0;
  const filledJson = JSON.stringify(filled);

  const insertSql =
    "INSERT INTO jagro_visits (" +
    "visit_id, visit_date, checklist, state, " +
    "filled_count, person_count, conflict_count, missing_count, " +
    "high_flags, model_calls, filled_json" +
    ") VALUES (" +
    `'${escapeSql(id)}', ` +
    `'${escapeSql(date)}', ` +
    `'${escapeSql(checklist)}', ` +
    `'${escapeSql(state)}', ` +
    `${counts.filled}, ` +
    `${counts.person}, ` +
    `${counts.conflict}, ` +
    `${counts.missing}, ` +
    `${high}, ` +
    `${modelCalls}, ` +
    `'${escapeSql(filledJson)}'` +
    ")";

  await execClickHouse(insertSql);
}

/**
 * Saves an evaluation score record to ClickHouse.
 */
export async function saveEvalToClickHouse(score: Score): Promise<void> {
  const status = clickhouseStatus();
  if (!status.ok) return;

  const reportJson = JSON.stringify(score);
  const insertSql = `INSERT INTO jagro_evals (report_json) VALUES ('${escapeSql(reportJson)}')`;
  await execClickHouse(insertSql);
}

/**
 * Loads visits from ClickHouse with optional date range filtering.
 */
export async function loadVisitsFromClickHouse(filter?: {
  from?: string;
  to?: string;
}): Promise<{ id: string; date: string; filled: Filled }[]> {
  const status = clickhouseStatus();
  if (!status.ok) return [];

  const conditions: string[] = [];
  if (filter?.from) {
    conditions.push(`visit_date >= '${escapeSql(filter.from)}'`);
  }
  if (filter?.to) {
    conditions.push(`visit_date <= '${escapeSql(filter.to)}'`);
  }

  const whereClause = conditions.length > 0 ? ` WHERE ${conditions.join(" AND ")}` : "";
  const sql = `SELECT visit_id, toString(visit_date) AS visit_date, filled_json FROM jagro_visits FINAL${whereClause} ORDER BY visit_date, visit_id FORMAT JSONEachRow`;

  const text = await queryClickHouse(sql);
  const trimmed = text.trim();
  if (!trimmed) return [];

  const rows: { id: string; date: string; filled: Filled }[] = [];
  for (const line of trimmed.split("\n")) {
    const l = line.trim();
    if (!l) continue;
    const row = JSON.parse(l);
    rows.push({
      id: row.visit_id ?? row.id,
      date: row.visit_date ?? row.date,
      filled: JSON.parse(row.filled_json) as Filled,
    });
  }
  return rows;
}

export async function saveItemEventsToClickHouse(events: any[]): Promise<void> {
  const status = clickhouseStatus();
  if (!status.ok || events.length === 0) return;

  const rows = events.map((e) => {
    const tsStr = typeof e.ts === "string" ? e.ts.replace("T", " ").substring(0, 19) : "";
    if (e.type === "first_fill") {
      return `('${escapeSql(e.visitId)}', '${escapeSql(e.itemId)}', '${escapeSql(e.type)}', '${escapeSql(tsStr)}', '${escapeSql(e.label || "")}', '${escapeSql(e.status || "")}', ${e.wasOpen ? 1 : 0}, '${escapeSql(JSON.stringify(e.value || ""))}', '', '', '', '')`;
    } else {
      return `('${escapeSql(e.visitId)}', '${escapeSql(e.itemId)}', '${escapeSql(e.type)}', '${escapeSql(tsStr)}', '${escapeSql(e.label || "")}', '', 0, '', '${escapeSql(e.fromStatus || "")}', '${escapeSql(JSON.stringify(e.fromValue || ""))}', '${escapeSql(JSON.stringify(e.toValue || ""))}', '${escapeSql(e.phrase || "")}')`;
    }
  });

  const sql = `INSERT INTO jagro_item_events (visit_id, item_id, event_type, ts, label, status, was_open, value, from_status, from_value, to_value, phrase) VALUES ${rows.join(", ")}`;
  await execClickHouse(sql);
}

export async function loadOpenCausesFromClickHouse(): Promise<{ itemId: string; label: string; openCount: number; totalCount: number }[]> {
  const sql = `
    SELECT
      item_id,
      any(latest_label) AS label,
      toUInt32(sum(latest_was_open)) AS openCount,
      toUInt32(count()) AS totalCount
    FROM (
      SELECT
        visit_id,
        item_id,
        argMax(label, ts) AS latest_label,
        if(argMax(was_open, ts) > 0, 1, 0) AS latest_was_open
      FROM jagro_item_events
      WHERE event_type = 'first_fill'
        AND visit_id NOT LIKE 'live-proof-%'
      GROUP BY visit_id, item_id
    )
    GROUP BY item_id
    HAVING openCount > 0
    ORDER BY openCount DESC, label ASC
    LIMIT 100
    FORMAT JSONEachRow
  `;
  const text = await queryClickHouse(sql);
  if (!text.trim()) return [];
  return text.trim().split("\n").map(l => {
    const row = JSON.parse(l);
    const totalCount = Number(row.totalCount);
    const openCount = Math.min(Number(row.openCount), totalCount);
    return { itemId: row.item_id, label: row.label, openCount, totalCount };
  });
}

/** Deletes a visit and its item events from ClickHouse synchronously. */
export async function deleteVisitFromClickHouse(id: string): Promise<void> {
  const status = clickhouseStatus();
  if (!status.ok) return;
  const safeId = escapeSql(id);
  await execClickHouse(`ALTER TABLE jagro_visits DELETE WHERE visit_id = '${safeId}' SETTINGS mutations_sync = 1`);
  await execClickHouse(`ALTER TABLE jagro_item_events DELETE WHERE visit_id = '${safeId}' SETTINGS mutations_sync = 1`);
}
