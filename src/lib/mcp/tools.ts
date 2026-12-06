import { aliasedTable, and, asc, desc, eq, gte, ilike, inArray, isNull, lt, or, sql } from "drizzle-orm";
import { z } from "zod";
import { db } from "@/db";
import {
  accessRequests,
  attendanceSessions,
  events,
  groupMembers,
  groups,
  memberDays,
  parentLinks,
  roles,
  signupEntries,
  signupSheets,
  signupSlotGroups,
  signupSlots,
  shopOrderStatuses,
  userStatuses,
  users,
} from "@/db/schema";
import { absencesForSeason, DEFAULT_ABSENCE_THRESHOLD } from "@/lib/absences";
import { pendingRequestCount } from "@/lib/attendance-requests";
import { queryAudit } from "@/lib/audit-query";
import { getEnv } from "@/lib/env";
import { countsTowardHours, totalMs } from "@/lib/hours";
import { leaderboardEntries, rankEntries } from "@/lib/leaderboard";
import { memberSessions, rosterForSeason, whoIsHere } from "@/lib/roster";
import { getCurrentSeason, getSeason, listSeasons } from "@/lib/seasons";
import { readSettings } from "@/lib/settings";
import { allOrders, listAllItems, myOrders, orderCounts } from "@/lib/shop";
import { describeTable, FILTER_OPS, listTables, MAX_ROWS, readRows, ToolError } from "./reader";
import { runSql, sqlAccess } from "./sql";

/**
 * The tools an AI assistant gets. Every one of them only reads.
 *
 * Anything with rules behind it (hours, absences, the leaderboard) calls the same library function the
 * admin pages use, so an assistant's numbers can't drift from what people see in the app.
 */
export type Tool<S extends z.ZodType = z.ZodType> = {
  name: string;
  description: string;
  input: S;
  run: (args: z.infer<S>) => Promise<unknown>;
};
const tool = <S extends z.ZodType>(t: Tool<S>): Tool => t as unknown as Tool;

const uuid = z.string().uuid();
const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Use a date like 2026-01-31.");
const seasonArg = { season_id: uuid.optional().describe("A season's id. Leave out for the current season.") };
const paging = {
  limit: z.number().int().min(1).max(MAX_ROWS).optional().describe(`How many to return (default 100, at most ${MAX_ROWS}).`),
  offset: z.number().int().min(0).optional().describe("How many to skip, for the next page."),
};

const round2 = (n: number) => Math.round(n * 100) / 100;
const hoursOf = (ms: number) => round2(ms / 3_600_000);
const dayStart = (d: string) => new Date(`${d}T00:00:00Z`);
const dayEnd = (d: string) => new Date(dayStart(d).getTime() + 86_400_000);

async function seasonOrThrow(id: string | undefined) {
  const season = id ? await getSeason(id) : await getCurrentSeason();
  if (!season) throw new ToolError("No season with that id. team_overview lists the seasons.");
  return season;
}

const page = <T>(rows: T[], limit: number, offset: number) => {
  const more = rows.length > limit;
  return { rows: rows.slice(0, limit), returned: Math.min(rows.length, limit), offset, more, next_offset: more ? offset + limit : null };
};

const count = async (q: Promise<{ n: number }[]>) => (await q)[0]?.n ?? 0;
const n = sql<number>`count(*)::int`;

const sessionView = (s: typeof attendanceSessions.$inferSelect) => ({
  id: s.id,
  user_id: s.userId,
  kind: s.kind,
  event_id: s.eventId,
  local_date: s.localDate,
  clock_in_at: s.clockInAt,
  clock_out_at: s.clockOutAt,
  minutes: s.clockOutAt ? Math.round((s.clockOutAt.getTime() - s.clockInAt.getTime()) / 60_000) : null,
  status: s.status,
  origin: s.origin,
  review_state: s.reviewState,
  self_reported: s.selfReported,
  counts_toward_hours: countsTowardHours(s),
  note: s.note,
});

export const TOOLS: Tool[] = [
  tool({
    name: "team_overview",
    description: "Start here. The team's name and timezone, its seasons (and which is current), how many people there are by role and status, which features are on, and what is waiting on an admin. All timestamps from every tool are UTC; use the timezone given here to talk about local times.",
    input: z.object({}),
    run: async () => {
      const [s, seasons, people, here] = await Promise.all([
        readSettings(),
        listSeasons(),
        db.select({ role: users.role, status: users.status, n }).from(users).groupBy(users.role, users.status),
        whoIsHere(),
      ]);
      const waiting = await Promise.all([
        count(db.select({ n }).from(attendanceSessions).where(eq(attendanceSessions.reviewState, "needs_review"))),
        count(db.select({ n }).from(attendanceSessions).where(eq(attendanceSessions.reviewState, "pending_approval"))),
        pendingRequestCount(),
        count(db.select({ n }).from(accessRequests).where(eq(accessRequests.status, "pending"))),
        count(db.select({ n }).from(parentLinks).where(eq(parentLinks.status, "pending"))),
      ]);
      return {
        team: { name: s.name, team_number: s.teamNumber, region: s.region, timezone: s.timezone },
        now: new Date(),
        seasons: seasons.map((x) => ({ id: x.id, name: x.name, is_current: x.isCurrent, start_date: x.startDate, end_date: x.endDate, build_start: x.buildStart, build_end: x.buildEnd, workdays: x.workdays })),
        people: people.map((p) => ({ role: p.role, status: p.status, count: p.n })),
        clocked_in_now: here.length,
        waiting_on_staff: {
          auto_closed_sessions_to_review: waiting[0],
          manual_time_awaiting_approval: waiting[1],
          attendance_change_requests: waiting[2],
          requests_to_join: waiting[3],
          parent_link_requests: waiting[4],
        },
        features: {
          outreach_tracking: s.outreachTrackingEnabled,
          shop: s.shopEnabled,
          shop_closes_at: s.shopClosesAt,
          leaderboard: getEnv().LEADERBOARD_ENABLED,
          manual_time_needs_approval: s.backfillRequiresApproval,
          off_hours_need_approval: s.offHoursRequiresApproval,
          auto_clockout_time: s.autoClockoutTime,
        },
      };
    },
  }),

  tool({
    name: "list_people",
    description: "Everyone with an account, with email, role, status and the groups they're in. Filter by role, status or part of a name or email. Parents are accounts too (role 'parent').",
    input: z.object({
      role: z.enum(roles).optional(),
      status: z.enum(userStatuses).optional().describe("Leave out for everyone, including deactivated and pending accounts."),
      search: z.string().max(100).optional().describe("Part of a name or email."),
      ...paging,
    }),
    run: async (a) => {
      const limit = a.limit ?? 200;
      const offset = a.offset ?? 0;
      const like = a.search ? `%${a.search.replace(/[%_\\]/g, "\\$&")}%` : null;
      const rows = await db
        .select({ id: users.id, name: users.name, email: users.email, role: users.role, status: users.status, created_at: users.createdAt, hidden_from_leaderboard: users.leaderboardHidden })
        .from(users)
        .where(and(a.role ? eq(users.role, a.role) : undefined, a.status ? eq(users.status, a.status) : undefined, like ? or(ilike(users.name, like), ilike(users.email, like)) : undefined))
        .orderBy(asc(users.name), asc(users.id))
        .limit(limit + 1)
        .offset(offset);
      const ids = rows.map((r) => r.id);
      const memberships = ids.length ? await db.select({ userId: groupMembers.userId, name: groups.name }).from(groupMembers).innerJoin(groups, eq(groups.id, groupMembers.groupId)).where(inArray(groupMembers.userId, ids)) : [];
      const byUser = new Map<string, string[]>();
      for (const m of memberships) byUser.set(m.userId, [...(byUser.get(m.userId) ?? []), m.name]);
      return page(rows.map((r) => ({ ...r, groups: byUser.get(r.id) ?? [] })), limit, offset);
    },
  }),

  tool({
    name: "get_person",
    description: "Everything about one person for a season: their account, groups, linked parents or students, hours, every attendance entry, usual days, sign-ups and shop orders. Give a user id, or an exact email.",
    input: z.object({ user_id: uuid.optional(), email: z.string().max(200).optional(), ...seasonArg }),
    run: async (a) => {
      if (!a.user_id && !a.email) throw new ToolError("Give a user_id or an email. list_people can find them.");
      const [u] = await db.select().from(users).where(a.user_id ? eq(users.id, a.user_id) : sql`lower(${users.email}) = ${a.email!.trim().toLowerCase()}`);
      if (!u) throw new ToolError("Nobody matches that. Try list_people with a search.");
      const season = await seasonOrThrow(a.season_id);
      const settings = await readSettings();
      const parent = aliasedTable(users, "parent");
      const student = aliasedTable(users, "student");
      const [sessions, groupRows, days, links, entries, orders] = await Promise.all([
        memberSessions(u.id, season.id),
        db.select({ id: groups.id, name: groups.name }).from(groupMembers).innerJoin(groups, eq(groups.id, groupMembers.groupId)).where(eq(groupMembers.userId, u.id)),
        db.select({ weekday: memberDays.weekday, attending: memberDays.attending }).from(memberDays).where(eq(memberDays.userId, u.id)).orderBy(asc(memberDays.weekday)),
        db
          .select({ link: parentLinks, parentName: parent.name, parentEmail: parent.email, studentName: student.name })
          .from(parentLinks)
          .innerJoin(parent, eq(parent.id, parentLinks.parentId))
          .innerJoin(student, eq(student.id, parentLinks.studentId))
          .where(or(eq(parentLinks.parentId, u.id), eq(parentLinks.studentId, u.id))),
        db
          .select({ entry: signupEntries, slot: signupSlots, eventId: events.id, eventTitle: events.title })
          .from(signupEntries)
          .innerJoin(signupSlots, eq(signupSlots.id, signupEntries.slotId))
          .innerJoin(signupSheets, eq(signupSheets.id, signupSlots.sheetId))
          .innerJoin(events, eq(events.id, signupSheets.eventId))
          .where(and(eq(signupEntries.userId, u.id), eq(events.seasonId, season.id)))
          .orderBy(asc(signupSlots.startsAt)),
        myOrders(u.id),
      ]);
      const attended = sessions.filter((s) => s.kind === "event" && s.eventId && s.reviewState !== "rejected" && s.reviewState !== "pending_approval");
      return {
        person: { id: u.id, name: u.name, email: u.email, role: u.role, status: u.status, created_at: u.createdAt, email_verified_at: u.emailVerifiedAt, signs_in_with_google: Boolean(u.googleSub), has_password: Boolean(u.passwordHash), hidden_from_leaderboard: u.leaderboardHidden },
        groups: groupRows,
        usual_days: days.map((d) => ({ weekday: d.weekday, attending: d.attending })),
        parent_links: links.map((l) => ({ parent_id: l.link.parentId, parent_name: l.parentName, parent_email: l.parentEmail, student_id: l.link.studentId, student_name: l.studentName, relationship: l.link.relationship, full_name: l.link.fullName, phone: l.link.phone, status: l.link.status, revoked_at: l.link.revokedAt })),
        season: { id: season.id, name: season.name },
        hours: hoursOf(totalMs(sessions)),
        events_attended: attended.length,
        ...(settings.outreachTrackingEnabled ? { outreach_events_attended: attended.filter((s) => s.isOutreach).length } : {}),
        attendance: sessions.map((s) => ({ ...sessionView(s), event_title: s.eventTitle, overlaps_another_entry: s.overlaps })),
        signups: entries.map((e) => ({ event_id: e.eventId, event_title: e.eventTitle, slot: e.slot.title, kind: e.slot.kind, starts_at: e.slot.startsAt, ends_at: e.slot.endsAt, status: e.entry.status, source: e.entry.source, note: e.entry.note, slot_cancelled: Boolean(e.slot.cancelledAt) })),
        shop_orders: orders,
      };
    },
  }),

  tool({
    name: "hours_summary",
    description: "Hours per active member for a season: the same numbers as the admin roster. Use this for anything about hours rather than adding up attendance rows yourself: overlapping entries are counted once, and rejected or not-yet-approved time is left out. Also gives days with time, events attended, and how many entries are waiting for review.",
    input: z.object({ ...seasonArg }),
    run: async (a) => {
      const season = await seasonOrThrow(a.season_id);
      const settings = await readSettings();
      const [roster, emails] = await Promise.all([rosterForSeason(season.id, settings.timezone), db.select({ id: users.id, email: users.email }).from(users)]);
      const emailOf = new Map(emails.map((e) => [e.id, e.email]));
      return {
        season: { id: season.id, name: season.name },
        members: roster.map((r) => ({
          user_id: r.userId,
          name: r.name,
          email: emailOf.get(r.userId) ?? null,
          role: r.role,
          hours: round2(r.hours),
          days_with_time: r.days,
          events_attended: r.eventsAttended,
          ...(settings.outreachTrackingEnabled ? { outreach_events_attended: r.outreachAttended } : {}),
          auto_closed_awaiting_review: r.needsReview,
          time_awaiting_approval: r.pendingApproval,
        })),
      };
    },
  }),

  tool({
    name: "list_attendance",
    description: "Individual clock-ins, newest first, with the person's name and the event (if any). Filter by person, event, date range (team-local dates), kind or review state. Each row says whether it counts toward hours. For totals use hours_summary.",
    input: z.object({
      ...seasonArg,
      user_id: uuid.optional(),
      event_id: uuid.optional(),
      from: day.optional().describe("First local date to include."),
      to: day.optional().describe("Last local date to include."),
      kind: z.enum(["event", "open"]).optional().describe("'open' is build-season time not tied to an event."),
      review_state: z.enum(["none", "needs_review", "approved", "rejected", "pending_approval"]).optional(),
      all_seasons: z.boolean().optional().describe("Look across every season instead of one."),
      ...paging,
    }),
    run: async (a) => {
      const limit = a.limit ?? 100;
      const offset = a.offset ?? 0;
      const season = a.all_seasons ? null : await seasonOrThrow(a.season_id);
      const rows = await db
        .select({ s: attendanceSessions, name: users.name, eventTitle: events.title })
        .from(attendanceSessions)
        .innerJoin(users, eq(users.id, attendanceSessions.userId))
        .leftJoin(events, eq(events.id, attendanceSessions.eventId))
        .where(
          and(
            season ? eq(attendanceSessions.seasonId, season.id) : undefined,
            a.user_id ? eq(attendanceSessions.userId, a.user_id) : undefined,
            a.event_id ? eq(attendanceSessions.eventId, a.event_id) : undefined,
            a.from ? gte(attendanceSessions.localDate, a.from) : undefined,
            a.to ? sql`${attendanceSessions.localDate} <= ${a.to}` : undefined,
            a.kind ? eq(attendanceSessions.kind, a.kind) : undefined,
            a.review_state ? eq(attendanceSessions.reviewState, a.review_state) : undefined,
          ),
        )
        .orderBy(desc(attendanceSessions.clockInAt), asc(attendanceSessions.id))
        .limit(limit + 1)
        .offset(offset);
      return page(rows.map((r) => ({ ...sessionView(r.s), name: r.name, event_title: r.eventTitle })), limit, offset);
    },
  }),

  tool({
    name: "who_is_here",
    description: "Who is clocked in right now, and since when.",
    input: z.object({}),
    run: async () => (await whoIsHere()).map((r) => ({ user_id: r.userId, name: r.name, since: r.since, kind: r.kind, event_title: r.eventTitle, origin: r.origin })),
  }),

  tool({
    name: "absences",
    description: "Who missed which events in a season: the same report as the admin Absences page. It counts finished, non-cancelled events (optionally only those whose title contains some text, like 'meeting') against active members, and doesn't hold an event against someone who joined after it.",
    input: z.object({
      ...seasonArg,
      title_contains: z.string().max(100).optional().describe("Only count events whose title contains this."),
      include_leads: z.boolean().optional().describe("Count leads as well as members."),
      min_missed: z.number().int().min(0).max(1000).optional().describe(`Only list people who missed at least this many (default ${DEFAULT_ABSENCE_THRESHOLD}; 0 lists everyone).`),
    }),
    run: async (a) => {
      const season = await seasonOrThrow(a.season_id);
      const threshold = a.min_missed ?? DEFAULT_ABSENCE_THRESHOLD;
      const { events: matched, rows } = await absencesForSeason({ seasonId: season.id, query: (a.title_contains ?? "").trim(), includeLeads: a.include_leads ?? false });
      return {
        season: { id: season.id, name: season.name },
        events_counted: matched.map((e) => ({ id: e.id, title: e.title, starts_at: e.startsAt })),
        min_missed: threshold,
        people: rows
          .filter((r) => r.missed.length >= threshold)
          .map((r) => ({ user_id: r.userId, name: r.name, role: r.role, missed: r.missed.length, attended: r.attended, expected: r.expected, events_missed: r.missed.map((e) => ({ id: e.id, title: e.title, starts_at: e.startsAt })) })),
      };
    },
  }),

  tool({
    name: "leaderboard",
    description: "The leaderboard exactly as members see it, ranked by hours or by share of events attended. Members who chose to hide themselves are left out here too. For every member's hours regardless, use hours_summary.",
    input: z.object({ ...seasonArg, by: z.enum(["hours", "attendance"]).optional().describe("Default: hours.") }),
    run: async (a) => {
      if (!getEnv().LEADERBOARD_ENABLED) return { enabled: false, message: "The leaderboard is switched off on this server. hours_summary still has everyone's hours." };
      const season = await seasonOrThrow(a.season_id);
      const { entries, endedEvents } = await leaderboardEntries(season.id);
      return {
        enabled: true,
        season: { id: season.id, name: season.name },
        by: a.by ?? "hours",
        finished_events: endedEvents,
        ranking: rankEntries(entries, a.by ?? "hours").map((e) => ({ rank: e.rank, user_id: e.userId, name: e.name, hours: round2(e.hours), events_attended: e.eventsAttended, attendance_rate: e.attendanceRate === null ? null : round2(e.attendanceRate) })),
      };
    },
  }),

  tool({
    name: "list_events",
    description: "Events in a season or date range, oldest first, each with how many people checked in and how many sign-up places are filled.",
    input: z.object({
      ...seasonArg,
      from: day.optional().describe("Only events starting on or after this date (UTC)."),
      to: day.optional().describe("Only events starting on or before this date (UTC)."),
      search: z.string().max(100).optional().describe("Part of the title."),
      include_cancelled: z.boolean().optional(),
      outreach_only: z.boolean().optional(),
      ...paging,
    }),
    run: async (a) => {
      const limit = a.limit ?? 100;
      const offset = a.offset ?? 0;
      // A date range on its own looks across seasons; otherwise stay within one.
      const season = a.season_id || !(a.from || a.to) ? await seasonOrThrow(a.season_id) : null;
      const rows = await db
        .select()
        .from(events)
        .where(
          and(
            season ? eq(events.seasonId, season.id) : undefined,
            a.from ? gte(events.startsAt, dayStart(a.from)) : undefined,
            a.to ? lt(events.startsAt, dayEnd(a.to)) : undefined,
            a.search ? ilike(events.title, `%${a.search.replace(/[%_\\]/g, "\\$&")}%`) : undefined,
            a.include_cancelled ? undefined : isNull(events.cancelledAt),
            a.outreach_only ? eq(events.isOutreach, true) : undefined,
          ),
        )
        .orderBy(asc(events.startsAt), asc(events.id))
        .limit(limit + 1)
        .offset(offset);
      const ids = rows.map((e) => e.id);
      const [checkins, places] = ids.length
        ? await Promise.all([
            db.select({ eventId: attendanceSessions.eventId, n }).from(attendanceSessions).where(and(eq(attendanceSessions.kind, "event"), inArray(attendanceSessions.eventId, ids), sql`${attendanceSessions.reviewState} not in ('rejected', 'pending_approval')`)).groupBy(attendanceSessions.eventId),
            db
              .select({ eventId: signupSheets.eventId, n })
              .from(signupEntries)
              .innerJoin(signupSlots, eq(signupSlots.id, signupEntries.slotId))
              .innerJoin(signupSheets, eq(signupSheets.id, signupSlots.sheetId))
              .where(and(inArray(signupSheets.eventId, ids), eq(signupEntries.status, "confirmed"), isNull(signupSlots.cancelledAt)))
              .groupBy(signupSheets.eventId),
          ])
        : [[], []];
      const inOf = new Map(checkins.map((c) => [c.eventId, c.n]));
      const placesOf = new Map(places.map((c) => [c.eventId, c.n]));
      return page(
        rows.map((e) => ({ id: e.id, title: e.title, starts_at: e.startsAt, ends_at: e.endsAt, location: e.locationText, cancelled_at: e.cancelledAt, is_outreach: e.isOutreach, source: e.source, season_id: e.seasonId, checked_in: inOf.get(e.id) ?? 0, signup_places_filled: placesOf.get(e.id) ?? 0 })),
        limit,
        offset,
      );
    },
  }),

  tool({
    name: "get_event",
    description: "One event in full: details, everyone who checked in, and its sign-up sheet with each slot, who holds it, who is waitlisted, and which groups it is reserved for.",
    input: z.object({ event_id: uuid }),
    run: async (a) => {
      const [e] = await db.select().from(events).where(eq(events.id, a.event_id));
      if (!e) throw new ToolError("No event with that id. list_events can find it.");
      const [sessions, [sheet]] = await Promise.all([
        db.select({ s: attendanceSessions, name: users.name }).from(attendanceSessions).innerJoin(users, eq(users.id, attendanceSessions.userId)).where(eq(attendanceSessions.eventId, e.id)).orderBy(asc(attendanceSessions.clockInAt)),
        db.select().from(signupSheets).where(eq(signupSheets.eventId, e.id)),
      ]);
      const slots = sheet ? await db.select().from(signupSlots).where(eq(signupSlots.sheetId, sheet.id)).orderBy(asc(signupSlots.position), asc(signupSlots.startsAt)) : [];
      const slotIds = slots.map((s) => s.id);
      const [entries, reserved] = slotIds.length
        ? await Promise.all([
            db.select({ entry: signupEntries, name: users.name, role: users.role }).from(signupEntries).innerJoin(users, eq(users.id, signupEntries.userId)).where(inArray(signupEntries.slotId, slotIds)).orderBy(asc(signupEntries.createdAt)),
            db.select({ slotId: signupSlotGroups.slotId, name: groups.name }).from(signupSlotGroups).innerJoin(groups, eq(groups.id, signupSlotGroups.groupId)).where(inArray(signupSlotGroups.slotId, slotIds)),
          ])
        : [[], []];
      return {
        event: { id: e.id, title: e.title, description: e.description, location: e.locationText, starts_at: e.startsAt, ends_at: e.endsAt, cancelled_at: e.cancelledAt, is_outreach: e.isOutreach, source: e.source, season_id: e.seasonId, check_in_verification: e.verification },
        attendance: sessions.map((r) => ({ ...sessionView(r.s), name: r.name })),
        signup_sheet: sheet
          ? {
              title: sheet.title,
              description: sheet.description,
              closed_at: sheet.closedAt,
              slots: slots.map((s) => {
                const people = entries.filter((x) => x.entry.slotId === s.id);
                return {
                  id: s.id,
                  title: s.title,
                  kind: s.kind,
                  description: s.description,
                  starts_at: s.startsAt,
                  ends_at: s.endsAt,
                  capacity: s.capacity,
                  audience: s.audience,
                  cancelled_at: s.cancelledAt,
                  reserved_for_groups: reserved.filter((r) => r.slotId === s.id).map((r) => r.name),
                  opens_to_all_at: s.opensToAllAt,
                  confirmed: people.filter((x) => x.entry.status === "confirmed").map((x) => ({ user_id: x.entry.userId, name: x.name, role: x.role, note: x.entry.note, source: x.entry.source })),
                  waitlisted: people.filter((x) => x.entry.status === "waitlisted").map((x) => ({ user_id: x.entry.userId, name: x.name, role: x.role, note: x.entry.note })),
                };
              }),
            }
          : null,
      };
    },
  }),

  tool({
    name: "shop_orders",
    description: "Merch orders with their lines (item, size, quantity, text to print), buyer and status, plus a count by status. Amounts are in cents.",
    input: z.object({ status: z.enum(shopOrderStatuses).optional() }),
    run: async (a) => {
      const [orders, counts] = await Promise.all([allOrders(a.status), orderCounts()]);
      return { counts, orders };
    },
  }),

  tool({
    name: "shop_items",
    description: "Everything in the merch shop, including hidden items, with sizes and stock. Prices are in cents.",
    input: z.object({}),
    run: async () => listAllItems(),
  }),

  tool({
    name: "search_audit",
    description: "The audit log, newest first: who did what and when, with before and after values. Filter by the start of an action name (like 'user.' or 'attendance.'), by who did it, or by date. 50 per page.",
    input: z.object({ action_prefix: z.string().max(100).optional(), actor_id: uuid.optional(), from: day.optional(), to: day.optional(), page: z.number().int().min(1).optional() }),
    run: async (a) => {
      const r = await queryAudit({ action: a.action_prefix, actorId: a.actor_id, from: a.from, to: a.to, page: a.page });
      return { total: r.total, page: r.page, pages: r.pages, entries: r.rows.map(({ a: e, actorName }) => ({ at: e.createdAt, actor_id: e.actorId, actor_name: actorName, action: e.action, target_type: e.targetType, target_id: e.targetId, before: e.before, after: e.after })) };
    },
  }),

  tool({
    name: "list_tables",
    description: "Every table you can read directly, with a row count and what it holds. Use with describe_table and read_rows when no other tool answers the question.",
    input: z.object({}),
    run: async () => listTables(),
  }),

  tool({
    name: "describe_table",
    description: "A table's columns, their types, and which other table each id column points to.",
    input: z.object({ table: z.string().max(63) }),
    run: async (a) => describeTable(a.table),
  }),

  tool({
    name: "read_rows",
    description: `Rows from one table, with filters, a sort and paging (at most ${MAX_ROWS} per call). Column names are the ones describe_table shows. To combine tables, read each and match on the id columns, or use run_sql.`,
    input: z.object({
      table: z.string().max(63),
      columns: z.array(z.string().max(63)).max(60).optional().describe("Leave out for all columns."),
      filters: z
        .array(z.object({ column: z.string().max(63), op: z.enum(FILTER_OPS), value: z.union([z.string(), z.number(), z.boolean(), z.array(z.union([z.string(), z.number()]))]).optional() }))
        .max(20)
        .optional()
        .describe("All must hold. 'in' takes a list; 'contains' is a case-insensitive text search; is_null and not_null take no value."),
      order_by: z.string().max(63).optional(),
      descending: z.boolean().optional(),
      ...paging,
    }),
    run: async (a) => readRows(a),
  }),
];

/** Offered only when the read-only database login could be set up (see sql.ts). */
export const RUN_SQL: Tool = tool({
  name: "run_sql",
  description: `Run one read-only PostgreSQL SELECT (WITH is fine) over the tables from list_tables, for questions the other tools can't answer: joins, grouping, counting. At most ${MAX_ROWS} rows come back and a query is stopped after 5 seconds. Table and column names are exactly those in list_tables and describe_table. Don't work out hours, absences or leaderboard places with this: hours_summary, absences and leaderboard apply rules the tables don't show.`,
  input: z.object({ query: z.string().min(1).max(20_000) }),
  run: async (a) => runSql(a.query),
});

/** The tools to offer right now. */
export async function availableTools(): Promise<Tool[]> {
  return (await sqlAccess()).ok ? [...TOOLS, RUN_SQL] : TOOLS;
}
