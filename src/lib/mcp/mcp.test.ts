import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb, hasTestDb } from "@/test/db";

describe.skipIf(!hasTestDb)("read-only access for an AI assistant", () => {
  let drop: () => Promise<void>;
  const u: Record<string, string> = {};
  let seasonId: string;
  let eventId: string;
  let token: string;
  let tokenId: string;

  const at = (iso: string) => new Date(iso);

  beforeAll(async () => {
    process.env.APP_URL = "http://localhost:3000";
    drop = (await createTestDb()).drop;
    const { db } = await import("@/db");
    const { users, teamSettings, seasons, events, attendanceSessions, sharedLogins, sessions } = await import("@/db/schema");
    await db.insert(teamSettings).values({ id: 1, name: "Test Robotics", timezone: "America/New_York", setupCompletedAt: new Date(), sessionSecret: "TOP-SECRET-SESSION", mcpEnabled: true });
    seasonId = (await db.insert(seasons).values({ name: "2026", startDate: "2026-01-01", isCurrent: true }).returning())[0]!.id;
    const mk = async (key: string, role: "member" | "lead" | "admin" | "parent") => {
      u[key] = (await db.insert(users).values({ email: `${key}@x.com`, name: key, role, status: "active", passwordHash: `HASH-OF-${key}`, createdAt: at("2025-12-01T00:00:00Z") }).returning({ id: users.id }))[0]!.id;
    };
    await mk("admin", "admin");
    await mk("admin2", "admin");
    await mk("kid", "member");
    await mk("kid2", "member");
    eventId = (await db.insert(events).values({ seasonId, title: "Kickoff meeting", startsAt: at("2026-01-10T15:00:00Z"), endsAt: at("2026-01-10T17:00:00Z") }).returning())[0]!.id;
    // kid: a 2h event check-in plus a 3h open session that overlaps it by an hour (4h in all), and one rejected hour.
    await db.insert(attendanceSessions).values([
      { userId: u.kid!, seasonId, kind: "event", eventId, localDate: "2026-01-10", clockInAt: at("2026-01-10T15:00:00Z"), clockOutAt: at("2026-01-10T17:00:00Z"), status: "closed" },
      { userId: u.kid!, seasonId, kind: "open", localDate: "2026-01-10", clockInAt: at("2026-01-10T16:00:00Z"), clockOutAt: at("2026-01-10T19:00:00Z"), status: "closed" },
      { userId: u.kid!, seasonId, kind: "open", localDate: "2026-01-11", clockInAt: at("2026-01-11T15:00:00Z"), clockOutAt: at("2026-01-11T16:00:00Z"), status: "closed", reviewState: "rejected" },
    ]);
    await db.insert(sharedLogins).values({ label: "Vendor", email: "team@vendor.com", passwordEnc: "ENC-PASSWORD", totpSecretEnc: "ENC-TOTP" });
    await db.insert(sessions).values({ id: "SESSION-HASH", userId: u.admin!, expiresAt: at("2030-01-01T00:00:00Z") });
    const made = await (await import("./tokens")).createMcpToken(u.admin!, "Test laptop");
    token = made.token;
    tokenId = made.id;
  });

  afterAll(async () => {
    await (await import("./sql")).tearDownSqlAccess();
    await drop?.();
  });

  const caller = () => ({ tokenId, userId: u.admin!, name: "admin" });
  let nextId = 1;
  async function rpc(method: string, params?: Record<string, unknown>) {
    const { handleRpc } = await import("./server");
    return (await handleRpc({ jsonrpc: "2.0", id: nextId++, method, params }, caller())) as { result?: Record<string, unknown>; error?: { code: number; message: string } };
  }
  /** Calls a tool the way a client would and returns its parsed answer, or the error text. */
  async function call(name: string, args: Record<string, unknown> = {}) {
    const r = await rpc("tools/call", { name, arguments: args });
    const result = r.result as { content: { text: string }[]; isError: boolean };
    return result.isError ? { error: result.content[0]!.text } : { data: JSON.parse(result.content[0]!.text) };
  }

  describe("connections", () => {
    it("accepts a live admin's secret and nothing else", async () => {
      const { callerForToken } = await import("./tokens");
      expect((await callerForToken(token))?.userId).toBe(u.admin);
      expect(await callerForToken(null)).toBeNull();
      expect(await callerForToken("nonsense")).toBeNull();
      expect(await callerForToken(`cmd_mcp_${"a".repeat(43)}`)).toBeNull();
    });

    it("stores only a hash of the secret", async () => {
      const { db } = await import("@/db");
      const { mcpTokens } = await import("@/db/schema");
      const rows = await db.select().from(mcpTokens);
      expect(JSON.stringify(rows)).not.toContain(token);
    });

    it("stops working when its owner is no longer an active admin, and when revoked", async () => {
      const { db } = await import("@/db");
      const { users } = await import("@/db/schema");
      const { eq } = await import("drizzle-orm");
      const t = await import("./tokens");
      const mine = await t.createMcpToken(u.admin2!, "Other");
      expect(await t.callerForToken(mine.token)).not.toBeNull();
      await db.update(users).set({ role: "lead" }).where(eq(users.id, u.admin2!));
      expect(await t.callerForToken(mine.token)).toBeNull();
      await db.update(users).set({ role: "admin", status: "deactivated" }).where(eq(users.id, u.admin2!));
      expect(await t.callerForToken(mine.token)).toBeNull();
      await db.update(users).set({ status: "active" }).where(eq(users.id, u.admin2!));
      expect(await t.callerForToken(mine.token)).not.toBeNull();
      expect(await t.revokeMcpToken(u.admin!, mine.id)).toBe(true);
      expect(await t.callerForToken(mine.token)).toBeNull();
      expect(await t.revokeMcpToken(u.admin!, mine.id)).toBe(false);
      expect((await t.listMcpTokens()).map((x) => x.id)).toEqual([tokenId]);
    });
  });

  describe("protocol", () => {
    it("introduces itself and lists read-only tools", async () => {
      const init = await rpc("initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "test", version: "1" } });
      expect(init.result).toMatchObject({ protocolVersion: "2025-06-18", serverInfo: { name: "command" }, capabilities: { tools: {} } });
      const list = await rpc("tools/list");
      const tools = list.result!.tools as { name: string; inputSchema: { type: string }; annotations: { readOnlyHint: boolean } }[];
      expect(tools.map((t) => t.name)).toEqual(expect.arrayContaining(["team_overview", "hours_summary", "absences", "read_rows", "run_sql"]));
      for (const t of tools) {
        expect(t.inputSchema.type).toBe("object");
        expect(t.annotations.readOnlyHint).toBe(true);
      }
    });

    it("answers pings, ignores notifications, and rejects what it doesn't know", async () => {
      const { handleRpc } = await import("./server");
      expect((await rpc("ping")).result).toEqual({});
      expect(await handleRpc({ jsonrpc: "2.0", method: "notifications/initialized" }, caller())).toBeNull();
      expect((await rpc("resources/list")).error?.code).toBe(-32601);
      expect((await rpc("tools/call", { name: "delete_everything", arguments: {} })).error?.code).toBe(-32602);
      expect(await handleRpc({ nope: true }, caller())).toMatchObject({ error: { code: -32600 } });
      const batch = (await handleRpc([{ jsonrpc: "2.0", id: 1, method: "ping" }, { jsonrpc: "2.0", method: "notifications/initialized" }], caller())) as unknown[];
      expect(batch).toHaveLength(1);
    });

    it("explains bad arguments instead of failing", async () => {
      expect((await call("get_event", { event_id: "not-an-id" })).error).toMatch(/event_id/);
      expect((await call("read_rows", { table: "users", limit: 100000 })).error).toMatch(/limit/);
    });

    it("writes every tool call to the audit log", async () => {
      const { db } = await import("@/db");
      const { auditLog } = await import("@/db/schema");
      const { eq } = await import("drizzle-orm");
      const before = (await db.select().from(auditLog).where(eq(auditLog.action, "mcp.call"))).length;
      await call("describe_table", { table: "users" });
      const rows = await db.select().from(auditLog).where(eq(auditLog.action, "mcp.call"));
      expect(rows.length).toBe(before + 1);
      expect(rows.at(-1)).toMatchObject({ actorId: u.admin, targetId: tokenId, after: { tool: "describe_table", args: { table: "users" } } });
    });
  });

  describe("tools with the team's rules behind them", () => {
    it("gives an overview", async () => {
      const { data } = await call("team_overview");
      expect(data.team).toMatchObject({ name: "Test Robotics", timezone: "America/New_York" });
      expect(data.seasons[0]).toMatchObject({ id: seasonId, is_current: true });
      expect(JSON.stringify(data)).not.toContain("TOP-SECRET-SESSION");
    });

    it("reports the same hours as the admin roster", async () => {
      const { rosterForSeason } = await import("@/lib/roster");
      const roster = await rosterForSeason(seasonId, "America/New_York");
      const { data } = await call("hours_summary");
      for (const r of roster) {
        const mine = data.members.find((m: { user_id: string }) => m.user_id === r.userId);
        expect(mine.hours).toBeCloseTo(r.hours, 2);
        expect(mine.events_attended).toBe(r.eventsAttended);
      }
      // Overlap counted once, rejected hour left out.
      expect(data.members.find((m: { user_id: string }) => m.user_id === u.kid).hours).toBe(4);
    });

    it("reports the same absences as the admin page", async () => {
      const { absencesForSeason } = await import("@/lib/absences");
      const lib = await absencesForSeason({ seasonId, query: "meeting" });
      const { data } = await call("absences", { title_contains: "meeting", min_missed: 1 });
      expect(data.events_counted.map((e: { id: string }) => e.id)).toEqual([eventId]);
      expect(data.people.map((p: { user_id: string }) => p.user_id).sort()).toEqual(lib.rows.filter((r) => r.missed.length >= 1).map((r) => r.userId).sort());
      expect(data.people.map((p: { name: string }) => p.name)).toEqual(["kid2"]);
    });

    it("shows the leaderboard as members see it: people who hid themselves stay hidden", async () => {
      const { db } = await import("@/db");
      const { users } = await import("@/db/schema");
      const { eq } = await import("drizzle-orm");
      expect((await call("leaderboard")).data.ranking[0]).toMatchObject({ name: "kid", rank: 1, hours: 4 });
      await db.update(users).set({ leaderboardHidden: true }).where(eq(users.id, u.kid!));
      expect((await call("leaderboard")).data.ranking.map((r: { name: string }) => r.name)).not.toContain("kid");
      await db.update(users).set({ leaderboardHidden: false }).where(eq(users.id, u.kid!));
    });

    it("describes one person without their credentials", async () => {
      const { data } = await call("get_person", { email: "KID@x.com" });
      expect(data.person).toMatchObject({ id: u.kid, name: "kid", has_password: true });
      expect(data.hours).toBe(4);
      expect(data.attendance).toHaveLength(3);
      expect(data.attendance.filter((s: { counts_toward_hours: boolean }) => s.counts_toward_hours)).toHaveLength(2);
      expect(JSON.stringify(data)).not.toContain("HASH-OF-kid");
      expect((await call("get_person", {})).error).toMatch(/user_id or an email/);
    });

    it("lists people, events, attendance and the audit log", async () => {
      expect((await call("list_people", { role: "member" })).data.rows.map((p: { name: string }) => p.name)).toEqual(["kid", "kid2"]);
      expect((await call("list_people", { search: "kid2" })).data.returned).toBe(1);
      const evts = (await call("list_events")).data;
      expect(evts.rows[0]).toMatchObject({ id: eventId, checked_in: 1 });
      expect((await call("get_event", { event_id: eventId })).data.attendance[0]).toMatchObject({ name: "kid", minutes: 120 });
      const att = (await call("list_attendance", { user_id: u.kid, limit: 2 })).data;
      expect(att).toMatchObject({ returned: 2, more: true, next_offset: 2 });
      expect((await call("list_attendance", { review_state: "rejected" })).data.rows[0].counts_toward_hours).toBe(false);
      expect((await call("search_audit", { action_prefix: "mcp." })).data.total).toBeGreaterThan(0);
      expect((await call("shop_orders")).data.orders).toEqual([]);
    });
  });

  describe("reading tables", () => {
    it("lists only readable tables", async () => {
      const { data } = await call("list_tables");
      const names = data.map((t: { table: string }) => t.table);
      expect(names).toContain("users");
      expect(names).not.toContain("sessions");
      expect(names).not.toContain("auth_tokens");
      expect(data.find((t: { table: string }) => t.table === "users").rows).toBe(4);
    });

    it("never returns a removed column, however it's asked for", async () => {
      const all = (await call("read_rows", { table: "users" })).data;
      expect(all.returned).toBe(4);
      expect(Object.keys(all.rows[0])).not.toContain("password_hash");
      expect(JSON.stringify(all)).not.toContain("HASH-OF");
      expect((await call("read_rows", { table: "users", columns: ["password_hash"] })).error).toMatch(/no readable column/);
      expect((await call("read_rows", { table: "users", filters: [{ column: "password_hash", op: "contains", value: "HASH" }] })).error).toMatch(/no readable column/);
      expect((await call("read_rows", { table: "users", order_by: "password_hash" })).error).toMatch(/no readable column/);
      expect((await call("read_rows", { table: "sessions" })).error).toMatch(/No readable table/);
      expect((await call("read_rows", { table: 'users"; drop table users; --' })).error).toMatch(/No readable table/);
      expect(JSON.stringify((await call("read_rows", { table: "shared_logins" })).data)).not.toContain("ENC-");
    });

    it("filters, sorts and pages", async () => {
      const members = (await call("read_rows", { table: "users", columns: ["name"], filters: [{ column: "role", op: "eq", value: "member" }], order_by: "name", descending: true })).data;
      expect(members.rows).toEqual([{ name: "kid2" }, { name: "kid" }]);
      const some = (await call("read_rows", { table: "users", filters: [{ column: "id", op: "in", value: [u.kid, u.kid2] }, { column: "name", op: "contains", value: "KID2" }] })).data;
      expect(some.rows.map((r: { id: string }) => r.id)).toEqual([u.kid2]);
      const range = (await call("read_rows", { table: "attendance_sessions", filters: [{ column: "clock_in_at", op: "gte", value: "2026-01-11T00:00:00Z" }, { column: "clock_out_at", op: "not_null" }] })).data;
      expect(range.returned).toBe(1);
      const paged = (await call("read_rows", { table: "users", limit: 3 })).data;
      expect(paged).toMatchObject({ returned: 3, more: true, next_offset: 3 });
      expect((await call("read_rows", { table: "users", filters: [{ column: "id", op: "eq", value: "not-a-uuid" }] })).error).toMatch(/doesn't fit the column/);
    });
  });

  describe("run_sql", () => {
    it("answers joins and aggregates over the readable views", async () => {
      const { data } = await call("run_sql", { query: "select u.name, count(*)::int as entries from attendance_sessions s join users u on u.id = s.user_id group by u.name order by u.name;" });
      expect(data).toMatchObject({ columns: ["name", "entries"], rows: [{ name: "kid", entries: 3 }], truncated: false });
      expect((await call("run_sql", { query: "with m as (select * from users where role = 'member') select count(*)::int as n from m" })).data.rows).toEqual([{ n: 2 }]);
    });

    it("can't reach anything outside those views", async () => {
      expect((await call("run_sql", { query: "select password_hash from users" })).error).toMatch(/does not exist/);
      expect((await call("run_sql", { query: "select * from public.users" })).error).toMatch(/isn't readable|permission denied/);
      expect((await call("run_sql", { query: "select * from public.sessions" })).error).toMatch(/permission denied/);
      expect((await call("run_sql", { query: "select * from sessions" })).error).toMatch(/does not exist/);
      expect((await call("run_sql", { query: "select query_to_xml('select password_hash from public.users', true, true, '')" })).error).toMatch(/permission denied/);
      expect((await call("run_sql", { query: "select set_config('role', 'command', true), query_to_xml('select * from public.sessions', true, true, '')" })).error).toMatch(/permission denied/);
      expect((await call("run_sql", { query: "select rolpassword from pg_authid" })).error).toMatch(/permission denied/);
      const everything = JSON.stringify((await call("run_sql", { query: "select * from users" })).data) + JSON.stringify((await call("run_sql", { query: "select * from team_settings" })).data) + JSON.stringify((await call("run_sql", { query: "select * from shared_logins" })).data);
      expect(everything).not.toMatch(/HASH-OF|TOP-SECRET|ENC-/);
    });

    it("can't change anything", async () => {
      const { db } = await import("@/db");
      const { users } = await import("@/db/schema");
      for (const query of [
        "update users set name = 'x'",
        "delete from users",
        "insert into users (email, name) values ('a@b.c', 'x') returning id",
        "with gone as (delete from users returning id) select * from gone",
        "select 1; delete from users",
        "select 1) as q; delete from users; select * from (select 1",
        "drop view users",
        "create table x (id int)",
      ]) {
        expect((await call("run_sql", { query })).error, query).toBeTruthy();
      }
      expect((await db.select().from(users)).map((x) => x.name).sort()).toEqual(["admin", "admin2", "kid", "kid2"]);
    });

    it("stops slow queries and leaves nothing behind on the connection", async () => {
      expect((await call("run_sql", { query: "select pg_sleep(30)" })).error).toMatch(/stopped/);
      // A lock taken in one call must not still be held in the next (the migration lock in particular).
      await call("run_sql", { query: "select pg_advisory_lock(727301)" });
      const { getPool } = await import("@/db");
      const got = await getPool().query("select pg_try_advisory_lock(727301) as ok");
      expect(got.rows[0].ok).toBe(true);
      await getPool().query("select pg_advisory_unlock_all()");
    }, 20_000);

    it("caps how much comes back", async () => {
      const { data } = await call("run_sql", { query: "select g from generate_series(1, 2000) g" });
      expect(data).toMatchObject({ returned: 500, truncated: true });
    });

    it("comes back after the views are dropped by a migration run", async () => {
      const { getPool } = await import("@/db");
      const sql = await import("./sql");
      await sql.tearDownSqlAccess();
      await getPool().query("drop schema if exists mcp cascade");
      expect((await call("run_sql", { query: "select count(*)::int as n from users" })).data.rows).toEqual([{ n: 4 }]);
    });
  });
});
