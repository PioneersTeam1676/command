import { sql, type SQL } from "drizzle-orm";
import { db } from "@/db";
import { exposedTables, type ExposedTable } from "./policy";

/** A problem the assistant can fix by asking differently. Its message is sent back as the tool's answer. */
export class ToolError extends Error {}

export const MAX_ROWS = 500;

export const FILTER_OPS = ["eq", "ne", "gt", "gte", "lt", "lte", "in", "contains", "is_null", "not_null"] as const;
export type FilterOp = (typeof FILTER_OPS)[number];
export type Filter = { column: string; op: FilterOp; value?: unknown };

export type ReadRowsInput = {
  table: string;
  columns?: string[];
  filters?: Filter[];
  order_by?: string;
  descending?: boolean;
  limit?: number;
  offset?: number;
};

function tableOrThrow(name: string): ExposedTable {
  const t = exposedTables().get(name);
  if (!t) throw new ToolError(`No readable table called "${name}". Use list_tables to see what there is.`);
  return t;
}

/** Only names from the policy ever reach the query, and they go in as quoted identifiers. */
function columnOrThrow(t: ExposedTable, name: string): SQL {
  if (!t.columns.some((c) => c.name === name)) throw new ToolError(`Table "${t.name}" has no readable column "${name}". Its columns: ${t.columns.map((c) => c.name).join(", ")}.`);
  return sql`${sql.identifier(name)}`;
}

const scalar = (v: unknown, what: string) => {
  if (typeof v === "string" || typeof v === "number" || typeof v === "boolean") return v;
  throw new ToolError(`${what} needs a text, number or true/false value.`);
};

function condition(t: ExposedTable, f: Filter): SQL {
  const col = columnOrThrow(t, f.column);
  const here = `Filter on "${f.column}" (${f.op})`;
  switch (f.op) {
    case "is_null":
      return sql`${col} is null`;
    case "not_null":
      return sql`${col} is not null`;
    case "in": {
      if (!Array.isArray(f.value) || f.value.length === 0 || f.value.length > 200) throw new ToolError(`${here} needs a list of 1 to 200 values.`);
      return sql`${col} in (${sql.join(f.value.map((v) => sql`${scalar(v, here)}`), sql`, `)})`;
    }
    case "contains":
      if (typeof f.value !== "string" || !f.value) throw new ToolError(`${here} needs some text to look for.`);
      return sql`${col}::text ilike ${`%${f.value.replace(/[%_\\]/g, "\\$&")}%`}`;
    default: {
      const op = { eq: sql`=`, ne: sql`<>`, gt: sql`>`, gte: sql`>=`, lt: sql`<`, lte: sql`<=` }[f.op];
      if (!op) throw new ToolError(`Unknown filter "${String(f.op)}". Use one of: ${FILTER_OPS.join(", ")}.`);
      return sql`${col} ${op} ${scalar(f.value, here)}`;
    }
  }
}

/** Drizzle wraps the driver's error, so the Postgres code and message may be one level down. */
const pgError = (e: unknown) => {
  const x = e as { code?: string; message?: string; cause?: { code?: string; message?: string } };
  return x?.cause?.code ? x.cause : x;
};
/** Postgres says "invalid input syntax for type uuid" and the like for a badly typed filter value: pass that on. */
const isBadValue = (e: unknown) => /^(22|42883|42804)/.test(String(pgError(e)?.code ?? ""));
const pgMessage = (e: unknown) => String(pgError(e)?.message ?? e);

export async function listTables() {
  const tables = [...exposedTables().values()];
  const counts = await db.execute<{ t: string; n: number }>(sql.join(tables.map((t) => sql`select ${t.name}::text as t, count(*)::int as n from public.${sql.identifier(t.name)}`), sql` union all `));
  const byName = new Map(counts.rows.map((r) => [r.t, r.n]));
  return tables.map((t) => ({ table: t.name, rows: byName.get(t.name) ?? 0, about: t.about }));
}

export function describeTable(name: string) {
  const t = tableOrThrow(name);
  return { table: t.name, about: t.about, columns: t.columns };
}

/** Rows of one table. No free SQL: table, columns, filters and sort are all checked against the policy. */
export async function readRows(input: ReadRowsInput) {
  const t = tableOrThrow(input.table);
  const names = input.columns?.length ? input.columns : t.columns.map((c) => c.name);
  const cols = sql.join(names.map((n) => columnOrThrow(t, n)), sql`, `);
  const filters = input.filters ?? [];
  if (filters.length > 20) throw new ToolError("At most 20 filters.");
  const where = filters.length ? sql` where ${sql.join(filters.map((f) => condition(t, f)), sql` and `)}` : sql``;
  // A stable order makes paging trustworthy: the caller's sort, then whatever the table starts with (its key).
  const first = sql`${sql.identifier(t.columns[0]!.name)}`;
  const order = input.order_by ? sql`${columnOrThrow(t, input.order_by)} ${input.descending ? sql`desc` : sql`asc`} nulls last, ${first}` : first;
  const limit = Math.min(Math.max(1, Math.trunc(input.limit ?? 100)), MAX_ROWS);
  const offset = Math.max(0, Math.trunc(input.offset ?? 0));
  try {
    const res = await db.execute(sql`select ${cols} from public.${sql.identifier(t.name)}${where} order by ${order} limit ${limit + 1} offset ${offset}`);
    const more = res.rows.length > limit;
    return { table: t.name, rows: res.rows.slice(0, limit), returned: Math.min(res.rows.length, limit), offset, more, next_offset: more ? offset + limit : null };
  } catch (e) {
    if (isBadValue(e)) throw new ToolError(`That filter value doesn't fit the column: ${pgMessage(e)}`);
    throw e;
  }
}
