import { and, asc, eq, inArray, isNull, lte } from "drizzle-orm";
import { db } from "@/db";
import { attendanceSessions, events, users, type Role } from "@/db/schema";
import { csvResponse, toCsv } from "@/lib/csv";
import { getSeason } from "@/lib/seasons";
import { formatInTz } from "@/lib/time";

export type AbsenceEvent = { id: string; title: string; startsAt: Date; endsAt: Date };
export type AbsenceMember = { id: string; name: string; role: string; createdAt: Date };
export type AbsenceRow = {
  userId: string;
  name: string;
  role: string;
  /** Matching events this member was expected at. */
  expected: number;
  attended: number;
  /** The events they were expected at and have no counted check-in for, oldest first. */
  missed: AbsenceEvent[];
};

export const DEFAULT_ABSENCE_THRESHOLD = 3;

const squash = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, "");

/**
 * Events have no type, so a series ("Pi Tech") is found by its title. Case, spaces and punctuation are
 * ignored: "pi tech" finds "Pi-Tech #4" and "PiTech". An empty search matches every event.
 */
export const matchesTitle = (title: string, query: string) => squash(title).includes(squash(query));

/**
 * Who was expected at an event: anyone whose account existed before it ended. Someone who joined in
 * November hasn't "missed" the September meetings.
 */
export const isExpected = (member: Pick<AbsenceMember, "createdAt">, event: Pick<AbsenceEvent, "endsAt">) =>
  member.createdAt.getTime() <= event.endsAt.getTime();

/** Threshold from a query string: a whole number from 1 up, otherwise the default. */
export function parseThreshold(raw: string | null | undefined): number {
  const n = Number(raw);
  return Number.isInteger(n) && n >= 1 && n <= 999 ? n : DEFAULT_ABSENCE_THRESHOLD;
}

/**
 * Missed and attended counts per member over a set of events. `attendedKeys` holds "userId:eventId" for
 * every check-in that counts. Most absences first, then by name.
 */
export function tallyAbsences(members: AbsenceMember[], evts: AbsenceEvent[], attendedKeys: ReadonlySet<string>): AbsenceRow[] {
  const ordered = [...evts].sort((a, b) => a.startsAt.getTime() - b.startsAt.getTime());
  return members
    .map((m) => {
      const expected = ordered.filter((e) => isExpected(m, e));
      const missed = expected.filter((e) => !attendedKeys.has(`${m.id}:${e.id}`));
      return { userId: m.id, name: m.name, role: m.role, expected: expected.length, attended: expected.length - missed.length, missed };
    })
    .sort((a, b) => b.missed.length - a.missed.length || a.name.localeCompare(b.name));
}

export type AbsenceQuery = { seasonId: string; query: string; includeLeads?: boolean; now?: Date };

/**
 * Absences for a season: active members against the season's finished, non-cancelled events whose title
 * matches. A check-in counts under the roster's rules (not rejected, not still awaiting approval).
 */
export async function absencesForSeason({ seasonId, query, includeLeads = false, now = new Date() }: AbsenceQuery): Promise<{ events: AbsenceEvent[]; rows: AbsenceRow[] }> {
  const roleList: Role[] = includeLeads ? ["member", "lead"] : ["member"];
  const [members, seasonEvents] = await Promise.all([
    db
      .select({ id: users.id, name: users.name, role: users.role, createdAt: users.createdAt })
      .from(users)
      .where(and(eq(users.status, "active"), inArray(users.role, roleList)))
      .orderBy(asc(users.name)),
    db
      .select({ id: events.id, title: events.title, startsAt: events.startsAt, endsAt: events.endsAt })
      .from(events)
      .where(and(eq(events.seasonId, seasonId), isNull(events.cancelledAt), lte(events.endsAt, now)))
      .orderBy(asc(events.startsAt)),
  ]);
  const matched = seasonEvents.filter((e) => matchesTitle(e.title, query));
  if (!matched.length) return { events: [], rows: tallyAbsences(members, [], new Set()) };
  const sessions = await db
    .select({ userId: attendanceSessions.userId, eventId: attendanceSessions.eventId, reviewState: attendanceSessions.reviewState })
    .from(attendanceSessions)
    .where(and(eq(attendanceSessions.kind, "event"), inArray(attendanceSessions.eventId, matched.map((e) => e.id))));
  const attended = new Set(sessions.filter((s) => s.reviewState !== "rejected" && s.reviewState !== "pending_approval").map((s) => `${s.userId}:${s.eventId}`));
  return { events: matched, rows: tallyAbsences(members, matched, attended) };
}

/** The absences table as a CSV, one row per member. Admin only. */
export async function exportAbsences(q: AbsenceQuery & { threshold: number }, tz: string) {
  const season = await getSeason(q.seasonId);
  if (!season) return null;
  const { events: matched, rows } = await absencesForSeason(q);
  const body = rows.map((r) => [
    r.name,
    r.role,
    r.missed.length,
    r.attended,
    r.expected,
    r.missed.length >= q.threshold ? "yes" : "no",
    r.missed.map((e) => `${e.title} (${formatInTz(e.startsAt, tz, "yyyy-MM-dd")})`).join("; "),
  ]);
  const header = ["Member", "Role", "Missed", "Attended", `Expected (of ${matched.length} events)`, `Missed ${q.threshold} or more`, "Events missed"];
  const slug = `${season.name} ${q.query}`.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
  return csvResponse(`absences-${slug}.csv`, toCsv(header, body));
}
