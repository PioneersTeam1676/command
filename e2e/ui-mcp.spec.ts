import AxeBuilder from "@axe-core/playwright";
import { expect, test, type APIRequestContext } from "@playwright/test";
import { signIn } from "./helpers";

/** Runs after the phase specs (same database): relies on admin@school.edu existing. */
test.describe.configure({ mode: "serial" });

let bearer = "";

const rpc = (request: APIRequestContext, body: unknown, token = bearer) =>
  request.post("/api/mcp", { data: body, headers: { authorization: `Bearer ${token}`, "content-type": "application/json", accept: "application/json, text/event-stream" } });

test("the address doesn't exist until an admin turns it on", async ({ request }) => {
  const res = await rpc(request, { jsonrpc: "2.0", id: 1, method: "initialize", params: {} }, "cmd_mcp_" + "a".repeat(43));
  expect(res.status()).toBe(404);
  expect((await request.get("/api/mcp")).status()).toBe(404);
});

test("an admin turns it on and makes a connection, shown once", async ({ page }) => {
  await signIn(page, "admin@school.edu");
  await page.goto("/admin/settings");
  const card = page.locator("#ai-assistant");
  await expect(card.getByText("Off", { exact: true })).toBeVisible();
  await card.getByLabel("Allow admins to connect an AI assistant").check();
  await card.getByRole("button", { name: "Save" }).click();
  await expect(card.getByText("On", { exact: true })).toBeVisible();

  await card.getByLabel("New connection").fill("E2E laptop");
  await card.getByRole("button", { name: "Make a connection" }).click();
  const field = card.getByLabel("Command to connect Claude Code");
  await expect(field).toBeVisible();
  const command = await field.inputValue();
  expect(command).toMatch(/^claude mcp add --transport http command http:\/\/localhost:3100\/api\/mcp --header "Authorization: Bearer cmd_mcp_[A-Za-z0-9_-]+"$/);
  bearer = /Bearer (cmd_mcp_[A-Za-z0-9_-]+)/.exec(command)![1]!;
  await expect(card.getByText("E2E laptop")).toBeVisible();

  const axe = await new AxeBuilder({ page }).include("#ai-assistant").analyze();
  expect(axe.violations).toEqual([]);

  // Gone after a reload: the secret can't be read back.
  await page.reload();
  await expect(page.locator("#ai-assistant").getByText("E2E laptop")).toBeVisible();
  await expect(page.locator("#ai-assistant").getByLabel("Command to connect Claude Code")).toHaveCount(0);
});

test("an assistant can connect, list tools and read data, but not secrets", async ({ request }) => {
  const init = await rpc(request, { jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "e2e", version: "1" } } });
  expect(init.status()).toBe(200);
  expect((await init.json()).result.serverInfo.name).toBe("command");
  expect((await rpc(request, { jsonrpc: "2.0", method: "notifications/initialized" })).status()).toBe(202);

  const tools = (await (await rpc(request, { jsonrpc: "2.0", id: 2, method: "tools/list" })).json()).result.tools.map((t: { name: string }) => t.name);
  expect(tools).toEqual(expect.arrayContaining(["team_overview", "hours_summary", "read_rows", "run_sql"]));

  const call = async (name: string, args: Record<string, unknown> = {}) => {
    const r = (await (await rpc(request, { jsonrpc: "2.0", id: 3, method: "tools/call", params: { name, arguments: args } })).json()).result;
    return { isError: r.isError as boolean, text: r.content[0].text as string };
  };
  const overview = await call("team_overview");
  expect(overview.isError).toBe(false);
  expect(JSON.parse(overview.text).seasons.length).toBeGreaterThan(0);

  const people = await call("run_sql", { query: "select email from users where role = 'admin'" });
  expect(people.text).toContain("admin@school.edu");
  expect((await call("run_sql", { query: "select password_hash from public.users" })).isError).toBe(true);
  expect((await call("run_sql", { query: "delete from users" })).isError).toBe(true);
  expect((await call("read_rows", { table: "sessions" })).isError).toBe(true);

  expect((await request.get("/api/mcp", { headers: { authorization: `Bearer ${bearer}` } })).status()).toBe(405);
  expect((await rpc(request, { jsonrpc: "2.0", id: 4, method: "ping" }, "cmd_mcp_" + "b".repeat(43))).status()).toBe(401);
});

test("the questions it asked are in the audit log, and removing the connection cuts it off", async ({ page, request }) => {
  await signIn(page, "admin@school.edu");
  await page.goto("/admin/audit?action=mcp.");
  await expect(page.getByText("mcp.call").first()).toBeVisible();

  await page.goto("/admin/settings");
  const card = page.locator("#ai-assistant");
  await card.getByRole("button", { name: "Remove connection E2E laptop" }).click();
  await expect(card.getByText("None yet.")).toBeVisible();
  expect((await rpc(request, { jsonrpc: "2.0", id: 5, method: "ping" })).status()).toBe(401);

  // Leave the feature off, as the other specs found it.
  await card.getByLabel("Allow admins to connect an AI assistant").uncheck();
  await card.getByRole("button", { name: "Save" }).click();
  await expect(card.getByText("Off", { exact: true })).toBeVisible();
  expect((await rpc(request, { jsonrpc: "2.0", id: 6, method: "ping" })).status()).toBe(404);
});
