import { describe, expect, it } from "vitest";
import { isExpected, matchesTitle, parseThreshold, tallyAbsences, type AbsenceEvent, type AbsenceMember } from "./absences";

const at = (s: string) => new Date(s);
const ev = (id: string, day: string, title = "Pi Tech"): AbsenceEvent => ({ id, title, startsAt: at(`${day}T22:00:00Z`), endsAt: at(`${day}T23:30:00Z`) });
const member = (id: string, name: string, joined = "2026-08-01"): AbsenceMember => ({ id, name, role: "member", createdAt: at(`${joined}T12:00:00Z`) });

describe("matchesTitle", () => {
  it("ignores case, spaces and punctuation", () => {
    for (const title of ["Pi Tech", "PiTech #4", "pi-tech (week 2)", "Mandatory PI TECH"]) expect(matchesTitle(title, "pi tech")).toBe(true);
  });
  it("does not match other events", () => expect(matchesTitle("Outreach: Pie sale", "pi tech")).toBe(false));
  it("an empty search matches everything", () => expect(matchesTitle("Kickoff", "  ")).toBe(true));
});

describe("isExpected", () => {
  it("members are not expected at events that ended before they joined", () => {
    expect(isExpected(member("a", "A", "2026-11-01"), ev("e", "2026-09-10"))).toBe(false);
    expect(isExpected(member("a", "A", "2026-09-01"), ev("e", "2026-09-10"))).toBe(true);
  });
  it("joining during the event still counts as expected", () => {
    expect(isExpected({ createdAt: at("2026-09-10T22:30:00Z") }, ev("e", "2026-09-10"))).toBe(true);
  });
});

describe("parseThreshold", () => {
  it("accepts whole numbers from 1", () => expect([parseThreshold("1"), parseThreshold("5")]).toEqual([1, 5]));
  it("falls back to 3", () => expect([undefined, null, "", "0", "-2", "2.5", "abc"].map(parseThreshold)).toEqual([3, 3, 3, 3, 3, 3, 3]));
});

describe("tallyAbsences", () => {
  const events = [ev("e3", "2026-10-01"), ev("e1", "2026-09-03"), ev("e2", "2026-09-17"), ev("e4", "2026-10-15")];

  it("counts missed and attended, listing missed events oldest first", () => {
    const rows = tallyAbsences([member("a", "Avery")], events, new Set(["a:e2"]));
    expect(rows[0]).toMatchObject({ expected: 4, attended: 1 });
    expect(rows[0]!.missed.map((e) => e.id)).toEqual(["e1", "e3", "e4"]);
  });

  it("sorts most absences first, then by name", () => {
    const rows = tallyAbsences([member("a", "Avery"), member("b", "Blake"), member("c", "Casey")], events, new Set(["a:e1", "a:e2", "a:e3", "a:e4", "c:e1"]));
    expect(rows.map((r) => [r.name, r.missed.length])).toEqual([["Blake", 4], ["Casey", 3], ["Avery", 0]]);
  });

  it("does not count events from before a member joined", () => {
    const [row] = tallyAbsences([member("n", "Newbie", "2026-09-25")], events, new Set());
    expect(row).toMatchObject({ expected: 2, attended: 0 });
    expect(row!.missed.map((e) => e.id)).toEqual(["e3", "e4"]);
  });

  it("another member's check-in does not count", () => {
    const rows = tallyAbsences([member("a", "Avery")], [ev("e1", "2026-09-03")], new Set(["b:e1"]));
    expect(rows[0]!.missed).toHaveLength(1);
  });

  it("no events means nobody has missed anything", () => {
    expect(tallyAbsences([member("a", "Avery")], [], new Set())[0]).toMatchObject({ expected: 0, attended: 0, missed: [] });
  });
});
