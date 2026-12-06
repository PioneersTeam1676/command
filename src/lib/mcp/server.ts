import { z } from "zod";
import { audit } from "@/lib/audit";
import { ToolError } from "./reader";
import { availableTools } from "./tools";
import type { McpCaller } from "./tokens";

/**
 * The Model Context Protocol, as much of it as a read-only tool server needs: JSON-RPC 2.0 over plain
 * HTTP POST, no sessions and no streaming. Each request stands alone, so any app instance can answer it.
 */
const VERSIONS = ["2025-11-25", "2025-06-18", "2025-03-26", "2024-11-05"];

const INSTRUCTIONS =
  "Read-only access to a robotics team's Command data (people, attendance and hours, events, sign-ups, merch shop, audit log). " +
  "Start with team_overview. For hours, absences and leaderboard places always use hours_summary, absences and leaderboard: they apply the team's rules. " +
  "Use list_tables, describe_table and read_rows (or run_sql, when offered) for anything else. Nothing here can change data. " +
  "This is personal information about students: only repeat what the person asking needs.";

type Id = string | number | null;
type RpcResponse = { jsonrpc: "2.0"; id: Id; result: unknown } | { jsonrpc: "2.0"; id: Id; error: { code: number; message: string } };

const ok = (id: Id, result: unknown): RpcResponse => ({ jsonrpc: "2.0", id, result });
const fail = (id: Id, code: number, message: string): RpcResponse => ({ jsonrpc: "2.0", id, error: { code, message } });
const text = (value: string, isError = false) => ({ content: [{ type: "text", text: value }], isError });

const message = z.object({ jsonrpc: z.literal("2.0"), id: z.union([z.string(), z.number()]).optional(), method: z.string(), params: z.record(z.string(), z.unknown()).optional() });

async function callTool(caller: McpCaller, params: Record<string, unknown> | undefined) {
  const name = typeof params?.name === "string" ? params.name : "";
  const tool = (await availableTools()).find((t) => t.name === name);
  if (!tool) return null;
  const parsed = tool.input.safeParse(params?.arguments ?? {});
  if (!parsed.success) return text(`Those arguments don't fit ${name}: ${parsed.error.issues.map((i) => `${i.path.join(".") || "input"}: ${i.message}`).join("; ")}`, true);
  // Recorded before it runs, so even a call that fails halfway is in the log. ("args", not a name the scrubber redacts.)
  await audit({ actorId: caller.userId, action: "mcp.call", targetType: "mcp_token", targetId: caller.tokenId, after: { tool: name, args: parsed.data } });
  try {
    return text(JSON.stringify(await tool.run(parsed.data)));
  } catch (e) {
    if (e instanceof ToolError) return text(e.message, true);
    console.error(`[mcp] ${name} failed:`, e);
    return text("Something went wrong on the server while running that. It has been logged.", true);
  }
}

async function handleOne(raw: unknown, caller: McpCaller): Promise<RpcResponse | null> {
  const parsed = message.safeParse(raw);
  if (!parsed.success) return fail(null, -32600, "Invalid request.");
  const { id, method, params } = parsed.data;
  // Notifications (no id) never get an answer.
  if (id === undefined) return null;
  switch (method) {
    case "initialize": {
      const asked = typeof params?.protocolVersion === "string" ? params.protocolVersion : "";
      return ok(id, { protocolVersion: VERSIONS.includes(asked) ? asked : VERSIONS[0], capabilities: { tools: { listChanged: false } }, serverInfo: { name: "command", title: "Command", version: "1.0.0" }, instructions: INSTRUCTIONS });
    }
    case "ping":
      return ok(id, {});
    case "tools/list":
      return ok(id, {
        tools: (await availableTools()).map((t) => ({ name: t.name, description: t.description, inputSchema: z.toJSONSchema(t.input, { io: "input" }), annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false } })),
      });
    case "tools/call": {
      const result = await callTool(caller, params);
      return result ? ok(id, result) : fail(id, -32602, `Unknown tool: ${String(params?.name ?? "")}`);
    }
    default:
      return fail(id, -32601, `Method not found: ${method}`);
  }
}

/** Answers one HTTP body: a single message or a batch. `null` means there is nothing to send back (202). */
export async function handleRpc(body: unknown, caller: McpCaller): Promise<RpcResponse | RpcResponse[] | null> {
  if (Array.isArray(body)) {
    if (body.length === 0 || body.length > 20) return fail(null, -32600, "Send between 1 and 20 messages.");
    const out: RpcResponse[] = [];
    for (const m of body) {
      const r = await handleOne(m, caller);
      if (r) out.push(r);
    }
    return out.length ? out : null;
  }
  return handleOne(body, caller);
}
