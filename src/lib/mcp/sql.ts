import { randomBytes } from "node:crypto";
import { Pool } from "pg";
import { getPool } from "@/db";
import { exposedTables } from "./policy";
import { MAX_ROWS, ToolError } from "./reader";

/**
 * `run_sql`: free SELECTs for an AI assistant, made safe by Postgres rather than by reading the query.
 *
 * Queries run on their own connection as a separate login role. That role can use one schema, `mcp`,
 * which holds a view per readable table showing only the readable columns (built from the same policy
 * the table reader uses). It has no rights on `public`, so no query, however it is written, can reach
 * a password hash or change a row.
 *
 * The app makes the role itself and gives it a fresh random password each time it starts, kept only in
 * memory, so there is nothing for whoever runs the server to configure. If the app's database user
 * isn't allowed to create roles, the tool is simply not offered.
 *
 * Why not `SET ROLE` on the main connection: a query could call set_config('role', ...) and then a
 * function that runs more SQL, and climb back out. A separate login has nowhere to climb to.
 */
export const SQL_SCHEMA = "mcp";
const TIMEOUT_MS = 5_000;
const MAX_QUERY_CHARS = 20_000;
const MAX_ANSWER_CHARS = 400_000;

type State = { ok: true; pool: Pool; role: string } | { ok: false; reason: string };
const g = globalThis as unknown as { __mcpSql?: Promise<State> };

const ident = (s: string) => `"${s.replace(/"/g, '""')}"`;

/** Roles belong to the whole database server, and dev, test and e2e databases share one: name it per database. */
export const roleNameFor = (database: string) => `command_mcp_${database.toLowerCase().replace(/[^a-z0-9_]/g, "_")}`.slice(0, 63);

async function setUp(): Promise<State> {
  const main = getPool();
  const client = await main.connect();
  let role = "";
  // Hex only, so it is safe to put straight into the statement (ALTER ROLE takes no parameters).
  const password = randomBytes(24).toString("hex");
  try {
    const { rows } = await client.query<{ db: string }>("select current_database() as db");
    const database = rows[0]!.db;
    role = roleNameFor(database);
    await client.query("begin");
    // Serialise set-up across processes pointing at the same database.
    await client.query("select pg_advisory_xact_lock(727302)");
    const exists = await client.query("select 1 from pg_roles where rolname = $1", [role]);
    if (!exists.rowCount) await client.query(`create role ${ident(role)} nologin`);
    await client.query(`alter role ${ident(role)} with login nosuperuser nocreatedb nocreaterole noreplication password '${password}'`);
    await client.query(`alter role ${ident(role)} set default_transaction_read_only = on`);
    await client.query(`alter role ${ident(role)} set statement_timeout = ${TIMEOUT_MS}`);
    await client.query(`alter role ${ident(role)} set search_path = ${SQL_SCHEMA}`);
    await client.query(`drop schema if exists ${SQL_SCHEMA} cascade`);
    await client.query(`create schema ${SQL_SCHEMA}`);
    for (const t of exposedTables().values()) {
      await client.query(`create view ${SQL_SCHEMA}.${ident(t.name)} as select ${t.columns.map((c) => ident(c.name)).join(", ")} from public.${ident(t.name)}`);
    }
    await client.query(`grant usage on schema ${SQL_SCHEMA} to ${ident(role)}`);
    await client.query(`grant select on all tables in schema ${SQL_SCHEMA} to ${ident(role)}`);
    await client.query("commit");
    const url = new URL(process.env.DATABASE_URL!);
    url.username = role;
    url.password = password;
    const pool = new Pool({ connectionString: url.toString(), max: 2, idleTimeoutMillis: 30_000 });
    pool.on("error", (err) => console.error("[mcp] idle sql client error:", err.message));
    // Prove the login works before offering the tool (pg_hba rules can refuse a new role).
    await (await pool.connect()).release();
    return { ok: true, pool, role };
  } catch (e) {
    await client.query("rollback").catch(() => undefined);
    const code = (e as { code?: string }).code;
    const reason = code === "42501" ? "the app's database user isn't allowed to create roles" : `the read-only database login couldn't be set up (${(e as Error).message})`;
    console.warn(`[mcp] run_sql is unavailable: ${reason}`);
    return { ok: false, reason };
  } finally {
    client.release();
  }
}

/** Sets up (once per process) the read-only login and its views. Never throws. */
export function sqlAccess(): Promise<State> {
  g.__mcpSql ??= setUp();
  return g.__mcpSql;
}

async function forget() {
  const state = await g.__mcpSql?.catch(() => undefined);
  g.__mcpSql = undefined;
  if (state?.ok) await state.pool.end().catch(() => undefined);
}

/** Closes the read-only login's connections and removes the role and views. For tests and clean shutdowns. */
export async function tearDownSqlAccess() {
  const state = await g.__mcpSql?.catch(() => undefined);
  await forget();
  if (!state?.ok) return;
  const main = getPool();
  await main.query(`drop schema if exists ${SQL_SCHEMA} cascade`).catch(() => undefined);
  await main.query(`drop role if exists ${ident(state.role)}`).catch(() => undefined);
}

export type SqlAnswer = { columns: string[]; rows: Record<string, unknown>[]; returned: number; truncated: boolean };

async function runOnce(state: Extract<State, { ok: true }>, query: string): Promise<SqlAnswer> {
  const client = await state.pool.connect();
  let broken = false;
  try {
    await client.query("begin transaction read only");
    await client.query(`set local statement_timeout = ${TIMEOUT_MS}`);
    // Wrapping it makes anything but a single SELECT a syntax error, and the parameter forces the
    // prepared-statement protocol, where Postgres itself refuses more than one statement.
    const res = await client.query({ text: `select * from (\n${query}\n) as q limit $1`, values: [MAX_ROWS + 1] });
    const truncated = res.rows.length > MAX_ROWS;
    const rows = res.rows.slice(0, MAX_ROWS) as Record<string, unknown>[];
    return { columns: res.fields.map((f) => f.name), rows, returned: rows.length, truncated };
  } catch (e) {
    broken = !(e as { code?: string }).code;
    throw e;
  } finally {
    // Leave nothing behind on a shared connection: settings changed by the query, or a session-level advisory lock.
    await client.query("rollback").catch(() => (broken = true));
    await client.query("discard all").catch(() => (broken = true));
    client.release(broken);
  }
}

const HINTS: Record<string, string> = {
  "42501": "That isn't readable from here. Only the tables in list_tables are, and only their listed columns.",
  "25006": "This connection is read-only.",
  "57014": `That took longer than ${TIMEOUT_MS / 1000} seconds and was stopped. Narrow it down.`,
  "42601": "Send one SELECT statement, with no semicolon-separated extras.",
  "42701": "Two result columns share a name. Give each column its own name with AS.",
};

/** Runs one SELECT as the read-only login. Throws ToolError for anything the assistant can fix by rewriting. */
export async function runSql(queryText: string): Promise<SqlAnswer> {
  const query = queryText.trim().replace(/;\s*$/, "");
  if (!query) throw new ToolError("Send a SELECT statement.");
  if (query.length > MAX_QUERY_CHARS) throw new ToolError("That query is too long.");
  let state = await sqlAccess();
  if (!state.ok) throw new ToolError(`run_sql isn't available on this server: ${state.reason}. Use read_rows and the other tools instead.`);
  try {
    let answer: SqlAnswer;
    try {
      answer = await runOnce(state, query);
    } catch (e) {
      // Another process (a restart, a second instance) gave the login a new password: set up again, once.
      if (!["28P01", "28000"].includes((e as { code?: string }).code ?? "")) throw e;
      await forget();
      state = await sqlAccess();
      if (!state.ok) throw new ToolError(`run_sql isn't available on this server: ${state.reason}.`);
      answer = await runOnce(state, query);
    }
    // Keep one answer from swallowing the assistant's whole context.
    while (answer.rows.length > 1 && JSON.stringify(answer.rows).length > MAX_ANSWER_CHARS) {
      answer = { ...answer, rows: answer.rows.slice(0, Math.ceil(answer.rows.length / 2)), truncated: true };
      answer.returned = answer.rows.length;
    }
    return answer;
  } catch (e) {
    if (e instanceof ToolError) throw e;
    const code = (e as { code?: string }).code;
    // Postgres error codes mean the query was at fault; anything without one is ours and should surface as a failure.
    if (!code) throw e;
    throw new ToolError(`${HINTS[code] ?? "Postgres rejected that query."} (${(e as Error).message})`);
  }
}
