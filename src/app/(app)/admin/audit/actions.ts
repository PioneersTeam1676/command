"use server";

import { eq } from "drizzle-orm";
import { revalidatePath } from "next/cache";
import { db } from "@/db";
import { auditLog } from "@/db/schema";
import { AuthError, requireActionUser } from "@/lib/auth/current-user";
import { isTechLead } from "@/lib/tech-lead";
import { uuidSchema } from "@/lib/validation";

export async function deleteAuditEntryAction(formData: FormData) {
  const user = await requireActionUser("lead");
  if (!(await isTechLead(user.id))) throw new AuthError("You don't have permission to do that.");

  const id = uuidSchema.safeParse(formData.get("id"));
  if (!id.success) return;

  // Deleting an audit entry deliberately does not create another audit entry.
  await db.delete(auditLog).where(eq(auditLog.id, id.data));
  revalidatePath("/admin/audit");
}
