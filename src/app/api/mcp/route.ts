import { NextResponse } from "next/server";
import { hit } from "@/lib/auth/rate-limit";
import { clientIp } from "@/lib/auth/request";
import { handleRpc } from "@/lib/mcp/server";
import { bearerOf, callerForToken } from "@/lib/mcp/tokens";
import { readSettings } from "@/lib/settings";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const HEADERS = { "cache-control": "no-store", "x-robots-tag": "noindex, nofollow" };
const MAX_BODY_BYTES = 256 * 1024;

const rpcError = (status: number, message: string, extra: Record<string, string> = {}) =>
  NextResponse.json({ jsonrpc: "2.0", id: null, error: { code: -32000, message } }, { status, headers: { ...HEADERS, ...extra } });

/**
 * Read-only access for an admin's AI assistant (Model Context Protocol over HTTP).
 *
 * There is no cookie and no same-origin check here: the bearer secret an admin made in Settings is the
 * only credential. While the feature is off the address answers 404, token or not, so an install that
 * never opted in gives nothing away.
 */
export async function POST(req: Request) {
  if (!(await readSettings()).mcpEnabled) return new NextResponse("Not found.", { status: 404, headers: HEADERS });

  const caller = await callerForToken(bearerOf(req));
  if (!caller) {
    // Only wrong secrets count toward this limit, so a guesser is slowed without touching real connections.
    const limited = !(await hit(`mcp:bad:${await clientIp()}`, 20, 600)).allowed;
    return limited ? rpcError(429, "Too many attempts. Wait a few minutes.", { "retry-after": "600" }) : rpcError(401, "This connection isn't valid. Ask a team admin for a new one.", { "www-authenticate": "Bearer" });
  }
  const rate = await hit(`mcp:token:${caller.tokenId}`, 300, 600);
  if (!rate.allowed) return rpcError(429, "Too many requests. Slow down and try again shortly.", { "retry-after": String(rate.retryAfterSeconds) });

  const raw = await req.text();
  if (raw.length > MAX_BODY_BYTES) return rpcError(413, "Request too large.");
  let body: unknown;
  try {
    body = JSON.parse(raw);
  } catch {
    return NextResponse.json({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error." } }, { status: 400, headers: HEADERS });
  }

  const answer = await handleRpc(body, caller);
  if (answer === null) return new NextResponse(null, { status: 202, headers: HEADERS });
  return NextResponse.json(answer, { headers: HEADERS });
}

/** No server-to-client stream and no sessions to end: the protocol says to answer 405 for both. */
const notAllowed = async () => ((await readSettings()).mcpEnabled ? new NextResponse("Method not allowed.", { status: 405, headers: { ...HEADERS, allow: "POST" } }) : new NextResponse("Not found.", { status: 404, headers: HEADERS }));
export const GET = notAllowed;
export const DELETE = notAllowed;
