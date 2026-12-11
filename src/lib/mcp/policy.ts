import { getTableName, is } from "drizzle-orm";
import { getTableConfig, PgTable } from "drizzle-orm/pg-core";
import * as schema from "@/db/schema";

/**
 * What an AI assistant connected through /api/mcp may read. ONE list, used by the table reader, by the
 * views behind `run_sql`, and by a test that fails when the schema gains a table or column this file
 * doesn't mention. Nothing is exposed by default: adding a column means deciding here.
 *
 * Rule of thumb: everything an admin can see is in; anything that is, or could be turned into, a
 * credential is out.
 */
type Exposure =
  | { hidden: true; why: string }
  | { about: string; omit?: readonly string[] };

export const EXPOSURE: Record<string, Exposure> = {
  // Credentials and plumbing: nothing here helps answer a question about the team.
  sessions: { hidden: true, why: "sign-in sessions (the id is a hash of the cookie)" },
  auth_tokens: { hidden: true, why: "email confirmation and password reset tokens" },
  rate_limits: { hidden: true, why: "rate-limit counters keyed by IP hash or account" },
  client_actions: { hidden: true, why: "offline retry bookkeeping" },
  checkin_codes: { hidden: true, why: "the secrets behind rotating check-in codes" },

  team_settings: { about: "The single row of team settings (name, timezone, feature switches, reminder times).", omit: ["vapid_private", "session_secret", "setup_token_hash", "google_ics_url"] },
  // avatar_url is a Google profile photo: kept out so Google profile data isn't passed on (see Privacy Policy).
  users: { about: "Everyone with an account: members, leads, admins and parents, with role and status.", omit: ["password_hash", "google_sub", "avatar_url"] },
  access_requests: { about: "Requests to join the team and how each was decided." },
  parent_invites: { about: "Invitations a student made for a parent (not the secret link itself).", omit: ["token_hash"] },
  parent_links: { about: "Which parent may see which student, with relationship, phone and approval status." },
  seasons: { about: "Seasons with their dates, build-season window and workdays. One is current." },
  events: { about: "Calendar events (made in the app or imported), including cancelled ones." },
  attendance_sessions: { about: "Every clock-in: who, when in and out, event or open build time, status and review state. For hours use the hours_summary tool: totals follow rules these rows alone don't show." },
  attendance_edit_requests: { about: "Members' requests to change or remove their own attendance entries, and the decision." },
  push_subscriptions: { about: "Which devices get push notifications (not their delivery keys).", omit: ["endpoint", "p256dh", "auth"] },
  notification_prefs: { about: "Per-person switches for each kind of notification." },
  member_days: { about: "Which weekdays each member said they usually attend." },
  notification_log: { about: "Notifications that were sent, and the result." },
  in_app_notifications: { about: "The in-app notification inbox." },
  jobs: { about: "Background jobs (reminders, syncs) and whether they ran." },
  audit_log: { about: "Recorded privileged actions, with who acted, when and the before and after values." },
  registry_state: { about: "State of the license check-in with the owner's registry.", omit: ["instance_token"] },
  signup_sheets: { about: "One sign-up sheet per event." },
  signup_slots: { about: "Shifts, items to bring, and the 'I'm going' spot on a sign-up sheet." },
  signup_entries: { about: "Who holds or is waitlisted for which slot." },
  groups: { about: "Named groups of people." },
  group_members: { about: "Who is in which group." },
  signup_slot_groups: { about: "Which groups a slot is reserved for." },
  shared_logins: { about: "Logins the team shares: label and email only, never the password or authenticator secret.", omit: ["password_enc", "totp_secret_enc"] },
  shared_login_groups: { about: "Which groups can see a shared login." },
  calendar_feeds: { about: "Who has a private calendar link and when it was last fetched.", omit: ["token_hash"] },
  shop_items: { about: "Merch shop items." },
  shop_item_sizes: { about: "Sizes and stock for each shop item." },
  shop_orders: { about: "Merch orders with buyer, status and total (in cents)." },
  shop_order_lines: { about: "The lines of each merch order." },
  mcp_tokens: { about: "AI assistant connections: who made each, when it was last used, whether it's revoked.", omit: ["token_hash"] },
};

export type ExposedColumn = { name: string; type: string; nullable: boolean; references?: string };
export type ExposedTable = { name: string; about: string; columns: ExposedColumn[] };

/** Every table in the Drizzle schema, by SQL name. */
export function schemaTables(): Map<string, PgTable> {
  const out = new Map<string, PgTable>();
  for (const v of Object.values(schema)) if (is(v, PgTable)) out.set(getTableName(v), v);
  return out;
}

let cached: Map<string, ExposedTable> | undefined;

/** The tables an assistant may read, each with only the columns it may read. */
export function exposedTables(): Map<string, ExposedTable> {
  if (cached) return cached;
  const out = new Map<string, ExposedTable>();
  for (const [name, table] of schemaTables()) {
    const rule = EXPOSURE[name];
    // Not listed means not exposed. The coverage test turns that silence into a failing build.
    if (!rule || "hidden" in rule) continue;
    const omit = new Set(rule.omit ?? []);
    const cfg = getTableConfig(table);
    const refs = new Map<string, string>();
    for (const fk of cfg.foreignKeys) {
      const r = fk.reference();
      r.columns.forEach((c, i) => refs.set(c.name, `${getTableName(r.foreignTable)}.${r.foreignColumns[i]!.name}`));
    }
    out.set(name, {
      name,
      about: rule.about,
      columns: cfg.columns.filter((c) => !omit.has(c.name)).map((c) => ({ name: c.name, type: c.getSQLType(), nullable: !c.notNull, references: refs.get(c.name) })),
    });
  }
  cached = out;
  return out;
}
