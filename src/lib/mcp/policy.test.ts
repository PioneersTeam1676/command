import { getTableConfig } from "drizzle-orm/pg-core";
import { describe, expect, it } from "vitest";
import { EXPOSURE, exposedTables, schemaTables } from "./policy";

/** Names that are, or can be turned into, a credential. A readable column matching one needs a decision here. */
const SENSITIVE = /password|secret|token|hash|_enc$|p256dh|^auth$|endpoint|private|google_sub|ics_url/;
/** Looked at and fine to read: the public half of the push key pair, and a yes/no flag (not a password). */
const REVIEWED = new Set(["team_settings.vapid_public", "users.must_change_password"]);

describe("what an AI assistant may read", () => {
  it("makes a decision about every table in the schema", () => {
    const undecided = [...schemaTables().keys()].filter((t) => !(t in EXPOSURE));
    expect(undecided, "add these tables to EXPOSURE in src/lib/mcp/policy.ts (hidden, or readable minus secret columns)").toEqual([]);
  });

  it("has no rule for a table or column that no longer exists", () => {
    const tables = schemaTables();
    for (const [name, rule] of Object.entries(EXPOSURE)) {
      const table = tables.get(name);
      expect(table, `EXPOSURE lists "${name}", which isn't in the schema`).toBeDefined();
      if ("hidden" in rule) continue;
      const cols = new Set(getTableConfig(table!).columns.map((c) => c.name));
      for (const c of rule.omit ?? []) expect(cols.has(c), `EXPOSURE omits ${name}.${c}, which isn't a column`).toBe(true);
    }
  });

  it("never offers a column that looks like a credential", () => {
    const leaks: string[] = [];
    for (const t of exposedTables().values()) for (const c of t.columns) if (SENSITIVE.test(c.name) && !REVIEWED.has(`${t.name}.${c.name}`)) leaks.push(`${t.name}.${c.name}`);
    expect(leaks, "omit these in EXPOSURE, or add them to REVIEWED here if they're safe to read").toEqual([]);
  });

  it("keeps the known secrets out", () => {
    const readable = exposedTables();
    for (const hidden of ["sessions", "auth_tokens", "rate_limits", "client_actions", "checkin_codes"]) expect(readable.has(hidden)).toBe(false);
    const cols = (t: string) => readable.get(t)!.columns.map((c) => c.name);
    expect(cols("users")).not.toContain("password_hash");
    expect(cols("users")).not.toContain("google_sub");
    expect(cols("users")).not.toContain("avatar_url");
    expect(cols("users")).toContain("email");
    expect(cols("shared_logins")).toEqual(["id", "label", "email", "created_at", "updated_at"]);
    expect(cols("mcp_tokens")).not.toContain("token_hash");
    expect(cols("team_settings")).not.toContain("session_secret");
  });

  it("knows which columns point at which tables", () => {
    const col = exposedTables().get("attendance_sessions")!.columns.find((c) => c.name === "user_id")!;
    expect(col.references).toBe("users.id");
  });
});
