import { AdminTabs, type AdminGroup } from "@/components/admin-tabs";
import { pendingReviewCount } from "@/lib/admin-pending";
import { requireUser, roleAtLeast } from "@/lib/auth/current-user";
import { isTechLead } from "@/lib/tech-lead";

export default async function AdminLayout({ children }: { children: React.ReactNode }) {
  const user = await requireUser({ min: "lead" });
  const isAdmin = roleAtLeast(user.role, "admin");
  const [pending, techLead] = await Promise.all([pendingReviewCount(isAdmin), isTechLead(user.id)]);
  const canManageRecords = isAdmin || techLead;
  const groups: AdminGroup[] = [
    {
      label: "Today",
      tabs: [
        { href: "/admin", label: "Overview" },
        { href: "/admin/review", label: "Needs review", count: pending },
        { href: "/admin/here", label: "Who's here" },
      ],
    },
    {
      label: "People",
      tabs: [
        { href: "/admin/roster", label: "Roster" },
        { href: "/admin/absences", label: "Absences" },
        ...(canManageRecords ? [{ href: "/admin/people", label: "Accounts" }, { href: "/admin/groups", label: "Groups" }] : []),
        ...(isAdmin ? [{ href: "/admin/shared-logins", label: "Shared logins" }] : []),
      ],
    },
    ...(canManageRecords
      ? [
          {
            label: "Team",
            tabs: [
              { href: "/admin/season", label: "Season" },
              ...(isAdmin ? [{ href: "/admin/notifications", label: "Notifications" }] : []),
              { href: "/admin/shop", label: "Shop" },
            ],
          },
          {
            label: isAdmin ? "System" : "Audit log",
            tabs: [
              ...(isAdmin ? [{ href: "/admin/settings", label: "Settings" }, { href: "/admin/exports", label: "Exports" }] : []),
              { href: "/admin/audit", label: "Audit log" },
            ],
          },
        ]
      : []),
  ];
  return (
    <div>
      <h1 className="mb-4 text-2xl font-semibold tracking-tight">Admin</h1>
      <AdminTabs groups={groups} />
      {children}
    </div>
  );
}
