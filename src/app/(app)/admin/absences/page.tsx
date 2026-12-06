import type { Metadata } from "next";
import Link from "next/link";
import { CalendarX, Download } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { EmptyState } from "@/components/ui/empty-state";
import { Input, Select } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { absencesForSeason, parseThreshold } from "@/lib/absences";
import { requireUser, roleAtLeast } from "@/lib/auth/current-user";
import { getCurrentSeason, getSeason, listSeasons } from "@/lib/seasons";
import { getSettings } from "@/lib/settings";
import { formatInTz } from "@/lib/time";

export const metadata: Metadata = { title: "Absences" };
export const dynamic = "force-dynamic";

type SP = { season?: string; q?: string; min?: string; leads?: string };

export default async function AbsencesPage({ searchParams }: { searchParams: Promise<SP> }) {
  const me = await requireUser({ min: "lead" });
  const sp = await searchParams;
  const [settings, seasons, current] = await Promise.all([getSettings(), listSeasons(), getCurrentSeason()]);
  const season = (sp.season ? await getSeason(sp.season) : undefined) ?? current;
  const query = (sp.q ?? "").trim().slice(0, 100);
  const threshold = parseThreshold(sp.min);
  const includeLeads = sp.leads === "1";
  const tz = settings.timezone;
  const { events, rows } = await absencesForSeason({ seasonId: season.id, query, includeLeads });
  const over = rows.filter((r) => r.missed.length >= threshold);
  const csv = new URLSearchParams({ season: season.id, q: query, min: String(threshold), ...(includeLeads ? { leads: "1" } : {}) });
  const cols = "md:grid-cols-[1fr_80px_80px_2fr]";
  const day = (d: Date) => formatInTz(d, tz, "MMM d");

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <form method="get" className="flex flex-wrap items-end gap-3">
          <div className="space-y-1.5">
            <Label htmlFor="q">Event title contains</Label>
            <Input id="q" name="q" defaultValue={query} placeholder="All events" className="w-56" />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="min">Flag at</Label>
            <Input id="min" name="min" type="number" min={1} max={999} defaultValue={threshold} className="w-20" />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="season">Season</Label>
            <Select id="season" name="season" defaultValue={season.id} className="w-52">
              {seasons.map((s) => <option key={s.id} value={s.id}>{s.name}{s.isCurrent ? " (current)" : ""}</option>)}
            </Select>
          </div>
          <label className="flex min-h-[44px] items-center gap-2 text-sm md:min-h-10">
            <input type="checkbox" name="leads" value="1" defaultChecked={includeLeads} className="size-4" />
            Include leads
          </label>
          <Button type="submit" variant="secondary">Show</Button>
        </form>
        {roleAtLeast(me.role, "admin") && events.length ? (
          <Button asChild variant="secondary"><Link href={`/api/export/absences?${csv}`}><Download aria-hidden />Download CSV</Link></Button>
        ) : null}
      </div>

      {events.length === 0 ? (
        <EmptyState icon={<CalendarX aria-hidden />} title="No finished events match">
          {query ? `Nothing in ${season.name} with "${query}" in the title has ended yet. Check the spelling, or clear the box to count every event.` : `No events in ${season.name} have ended yet.`}
        </EmptyState>
      ) : (
        <>
          <div className="space-y-1">
            <p className="text-[15px] font-medium" aria-live="polite">
              {over.length === 0 ? `Nobody has missed ${threshold} or more.` : `${over.length} ${over.length === 1 ? "member has" : "members have"} missed ${threshold} or more.`}
            </p>
            <p className="text-sm text-muted md:text-[13px]">
              Counting {events.length} finished {events.length === 1 ? "event" : "events"}: {events.map((e) => `${e.title} (${day(e.startsAt)})`).join(", ")}. Events before someone joined are not held against them.
            </p>
          </div>
          <Card className="overflow-hidden">
            <div className={`hidden gap-4 border-b bg-surface px-4 py-2 text-[13px] font-medium text-muted md:grid md:text-[12px] ${cols}`}>
              <span>Member</span><span className="text-right">Missed</span><span className="text-right">Attended</span><span>Missed on</span>
            </div>
            <ul className="divide-y">
              {rows.map((r) => (
                <li key={r.userId}>
                  <Link href={`/admin/roster/${r.userId}?season=${season.id}`} className={`grid gap-1 px-4 py-3 transition-colors duration-150 hover:bg-surface md:items-center md:gap-4 ${cols}`}>
                    <span className="flex flex-wrap items-center gap-2 font-medium">
                      {r.name}
                      {includeLeads && r.role !== "member" ? <span className="text-[13px] font-normal capitalize text-muted md:text-[12px]">{r.role}</span> : null}
                      {r.missed.length >= threshold ? <Badge tone="error">Missed {r.missed.length}</Badge> : null}
                    </span>
                    <span className="font-mono text-sm md:text-right"><span className="text-muted md:hidden">Missed </span>{r.missed.length}</span>
                    <span className="font-mono text-sm md:text-right"><span className="text-muted md:hidden">Attended </span>{r.attended} of {r.expected}</span>
                    <span className="text-sm text-muted">{r.missed.length ? r.missed.map((e) => day(e.startsAt)).join(", ") : r.expected ? "None" : "Joined after these"}</span>
                  </Link>
                </li>
              ))}
            </ul>
          </Card>
        </>
      )}
    </div>
  );
}
