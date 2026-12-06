import { and, desc, eq, isNull } from "drizzle-orm";
import { db } from "@/db";
import { mcpTokens, users } from "@/db/schema";
import { audit } from "@/lib/audit";
import { hashToken, randomToken } from "@/lib/auth/tokens";
import { getEnv } from "@/lib/env";

const PREFIX = "cmd_mcp_";
const SHAPE = /^cmd_mcp_[A-Za-z0-9_-]{32,64}$/;

export const mcpUrl = () => `${getEnv().APP_URL.replace(/\/$/, "")}/api/mcp`;

/** The line an admin pastes into a terminal to connect Claude Code. Holds the secret, so it is shown once. */
export const connectCommand = (token: string) => `claude mcp add --transport http command ${mcpUrl()} --header "Authorization: Bearer ${token}"`;

/** Makes a connection secret for this admin. The secret is returned here and never again. */
export async function createMcpToken(actorId: string, label: string): Promise<{ id: string; token: string }> {
  const token = `${PREFIX}${randomToken(32)}`;
  return db.transaction(async (tx) => {
    const [row] = await tx.insert(mcpTokens).values({ userId: actorId, label, tokenHash: hashToken(token) }).returning({ id: mcpTokens.id });
    await audit({ actorId, action: "mcp.token_create", targetType: "mcp_token", targetId: row!.id, after: { label } }, tx);
    return { id: row!.id, token };
  });
}

/** Stops a connection at once. Any admin can revoke any connection. */
export async function revokeMcpToken(actorId: string, id: string): Promise<boolean> {
  return db.transaction(async (tx) => {
    const [row] = await tx.update(mcpTokens).set({ revokedAt: new Date() }).where(and(eq(mcpTokens.id, id), isNull(mcpTokens.revokedAt))).returning({ label: mcpTokens.label, userId: mcpTokens.userId });
    if (!row) return false;
    await audit({ actorId, action: "mcp.token_revoke", targetType: "mcp_token", targetId: id, before: { label: row.label, ownerId: row.userId } }, tx);
    return true;
  });
}

/** Live connections, newest first, for the Settings page. */
export async function listMcpTokens() {
  return db
    .select({ id: mcpTokens.id, label: mcpTokens.label, createdAt: mcpTokens.createdAt, lastUsedAt: mcpTokens.lastUsedAt, ownerName: users.name, ownerRole: users.role, ownerStatus: users.status })
    .from(mcpTokens)
    .innerJoin(users, eq(users.id, mcpTokens.userId))
    .where(isNull(mcpTokens.revokedAt))
    .orderBy(desc(mcpTokens.createdAt));
}

export type McpCaller = { tokenId: string; userId: string; name: string };

/**
 * Who a bearer secret belongs to, if it may be used right now: not revoked, and its owner is still an
 * active admin (checked on every request, so demoting or deactivating someone cuts their assistant off).
 */
export async function callerForToken(raw: string | null): Promise<McpCaller | null> {
  if (!raw || !SHAPE.test(raw)) return null;
  const [row] = await db
    .select({ tokenId: mcpTokens.id, userId: users.id, name: users.name, role: users.role, status: users.status, lastUsedAt: mcpTokens.lastUsedAt })
    .from(mcpTokens)
    .innerJoin(users, eq(users.id, mcpTokens.userId))
    .where(and(eq(mcpTokens.tokenHash, hashToken(raw)), isNull(mcpTokens.revokedAt)));
  if (!row || row.role !== "admin" || row.status !== "active") return null;
  // "Last used" is for humans: once a minute is plenty, and it keeps a busy assistant from writing on every call.
  if (!row.lastUsedAt || Date.now() - row.lastUsedAt.getTime() > 60_000) await db.update(mcpTokens).set({ lastUsedAt: new Date() }).where(eq(mcpTokens.id, row.tokenId));
  return { tokenId: row.tokenId, userId: row.userId, name: row.name };
}

export function bearerOf(req: Request): string | null {
  const m = /^Bearer\s+(\S+)$/i.exec(req.headers.get("authorization") ?? "");
  return m ? m[1]! : null;
}
