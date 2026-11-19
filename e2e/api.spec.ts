import AxeBuilder from "@axe-core/playwright";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { expect, test, type Page } from "@playwright/test";
import { APP_URL } from "../playwright.config";
import { appReady, THEMES, useTheme } from "./support";

// The main flows of milestone 6. The tests run in order against one seeded database.
test.describe.configure({ mode: "serial" });

const stamp = Date.now().toString(36);
const tokenName = `Assistant ${stamp}`;
let token = "";

async function createToken(page: Page, name: string, readOnly = false): Promise<string> {
  await page.goto("/settings/tokens");
  await appReady(page);
  await page.getByRole("button", { name: "New API token" }).click();
  const dialog = page.getByRole("dialog", { name: "New API token" });
  await dialog.getByLabel("Name").fill(name);
  if (readOnly) await dialog.getByLabel(/Read only/).check();
  await dialog.getByRole("button", { name: "Create token" }).click();
  const ready = page.getByRole("dialog", { name: "The API token is ready" });
  const value = (await ready.getByRole("region", { name: "API token" }).innerText()).trim();
  await ready.getByRole("button", { name: "Done" }).click();
  await expect(ready).toBeHidden();
  return value;
}

async function revokeToken(page: Page, name: string): Promise<void> {
  await page.goto("/settings/tokens");
  await page.getByRole("button", { name: `Revoke: ${name}` }).click();
  await page.getByRole("alertdialog").getByRole("button", { name: "Revoke token" }).click();
  await expect(page.getByRole("button", { name: `Revoke: ${name}` })).toHaveCount(0);
}

function mcpClient(bearer: string) {
  const client = new Client({ name: "e2e-test", version: "1.0.0" });
  const transport = new StreamableHTTPClientTransport(new URL(`${APP_URL}/ext/mcp`), {
    requestInit: { headers: { Authorization: `Bearer ${bearer}` } },
  });
  return { client, transport };
}

const textOf = (result: unknown) =>
  JSON.parse((result as { content: { text: string }[] }).content[0]?.text ?? "null") as Record<
    string,
    unknown
  >;

test("create an API token in the app", async ({ page }) => {
  token = await createToken(page, tokenName);
  expect(token).toMatch(/^crm_[0-9a-f]{32}_[A-Za-z0-9_-]{43}$/);
  const row = page
    .getByRole("list", { name: "API tokens" })
    .getByRole("listitem")
    .filter({ hasText: tokenName });
  await expect(row).toContainText("Full access");
  await expect(row).toContainText("Never used");
  // The token is not on the page after the dialog is closed.
  await expect(page.locator("body")).not.toContainText(token.slice(-20));
});

test("call the REST API with the token", async ({ request }) => {
  const none = await request.get("/ext/api/v1/people?limit=1");
  expect(none.status()).toBe(401);
  const wrong = await request.get("/ext/api/v1/people?limit=1", {
    headers: { Authorization: `Bearer ${token.slice(0, -1)}${token.endsWith("A") ? "B" : "A"}` },
  });
  expect(wrong.status()).toBe(401);

  const auth = { Authorization: `Bearer ${token}` };
  const list = await request.get("/ext/api/v1/people?limit=1", { headers: auth });
  expect(list.status()).toBe(200);
  expect(((await list.json()) as { items: unknown[] }).items).toHaveLength(1);

  const created = await request.post("/ext/api/v1/companies", {
    headers: auth,
    data: { name: `Rest Company ${stamp}` },
  });
  expect(created.status(), await created.text()).toBe(201);
  // A token cannot make a token.
  const more = await request.post("/ext/api/v1/tokens", { headers: auth, data: { name: "More" } });
  expect(more.status()).toBe(403);
});

test("call one MCP tool with the official client", async ({ page }) => {
  const { client, transport } = mcpClient(token);
  await client.connect(transport);
  const { tools } = await client.listTools();
  expect(tools.map((tool) => tool.name)).toContain("create_person");

  const person = textOf(
    await client.callTool({
      name: "create_person",
      arguments: { firstName: "Mcp", lastName: `Made${stamp}`, email: `mcp.${stamp}@tools.example` },
    }),
  );
  expect(person.name).toBe(`Mcp Made${stamp}`);
  await client.callTool({
    name: "add_note",
    arguments: { type: "person", recordId: person.id, body: `A note from an MCP tool ${stamp}` },
  });
  await expect(async () => {
    const found = textOf(
      await client.callTool({ name: "search", arguments: { query: `Made${stamp}`, types: ["person"] } }),
    ) as { hits: { id: string }[] };
    expect(found.hits.map((hit) => hit.id)).toEqual([person.id]);
  }).toPass({ timeout: 10_000 });
  await client.close();

  // The app shows the work of the tool.
  await page.goto(`/people/${String(person.id)}`);
  await appReady(page);
  await expect(page.getByRole("heading", { name: `Mcp Made${stamp}` })).toBeVisible();
  await expect(page.getByRole("region", { name: "Timeline" })).toContainText(
    `A note from an MCP tool ${stamp}`,
  );

  // The token shows its use.
  await page.goto("/settings/tokens");
  const row = page
    .getByRole("list", { name: "API tokens" })
    .getByRole("listitem")
    .filter({ hasText: tokenName });
  await expect(row).toContainText("Last used");
});

test("a read-only token cannot change data through a tool", async ({ page }) => {
  const name = `Reader ${stamp}`;
  const readToken = await createToken(page, name, true);
  const { client, transport } = mcpClient(readToken);
  await client.connect(transport);
  const pipelines = await client.callTool({ name: "list_pipelines", arguments: {} });
  expect(pipelines.isError).toBeFalsy();
  const refused = await client.callTool({ name: "create_company", arguments: { name: `Never ${stamp}` } });
  expect(refused.isError).toBe(true);
  expect(textOf(refused)).toMatchObject({ error: { code: "forbidden" } });
  await client.close();
  await revokeToken(page, name);
});

test("a revoked token stops at once", async ({ page, request }) => {
  await revokeToken(page, tokenName);
  const after = await request.get("/ext/api/v1/people?limit=1", {
    headers: { Authorization: `Bearer ${token}` },
  });
  expect(after.status()).toBe(401);
  const { client, transport } = mcpClient(token);
  await expect(client.connect(transport)).rejects.toThrow();
});

test("the audit log shows each change with its user", async ({ page }) => {
  await page.goto("/settings/audit");
  await appReady(page);
  const log = page.getByRole("list", { name: "Audit log" });
  await expect(
    log.getByRole("listitem").filter({ hasText: `API token revoked: ${tokenName}` }),
  ).toContainText("Ada Okafor");
  await expect(
    log.getByRole("listitem").filter({ hasText: `API token created: ${tokenName}` }),
  ).toBeVisible();
  // The work of the MCP tool is in the log, with a link to the person.
  const made = log
    .getByRole("listitem")
    .filter({ hasText: `Mcp Made${stamp}` })
    .last();
  await expect(made).toContainText("created this person");
  await made.getByRole("link", { name: `Mcp Made${stamp}` }).click();
  await expect(page.getByRole("heading", { name: `Mcp Made${stamp}` })).toBeVisible();
});

for (const theme of THEMES) {
  test(`the API tokens page has no WCAG AA defect that axe can find, ${theme}`, async ({ page }) => {
    await useTheme(page, theme);
    const all: string[] = [];
    const check = async (label: string) => {
      await page.waitForLoadState("networkidle");
      await page.waitForTimeout(300);
      const result = await new AxeBuilder({ page })
        .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"])
        .analyze();
      all.push(
        ...result.violations.map(
          (v) =>
            `${label}: ${v.id} — ${v.nodes[0]?.target.join(" ") ?? ""} — ${v.nodes[0]?.failureSummary ?? ""}`,
        ),
      );
    };
    const name = `Axe ${theme} ${stamp}`;
    await page.goto("/settings/tokens");
    await appReady(page);
    await page.getByRole("heading", { name: "How to connect" }).waitFor();
    await check("empty or short list");
    await page.getByRole("button", { name: "New API token" }).click();
    const dialog = page.getByRole("dialog", { name: "New API token" });
    await dialog.getByLabel("Name").fill(name);
    await check("new token dialog");
    await dialog.getByRole("button", { name: "Create token" }).click();
    const ready = page.getByRole("dialog", { name: "The API token is ready" });
    await ready.waitFor();
    await check("token secret dialog");
    await ready.getByRole("button", { name: "Done" }).click();
    await page.getByRole("list", { name: "API tokens" }).waitFor();
    await check("token list");
    await page.getByRole("button", { name: `Revoke: ${name}` }).click();
    await page.getByRole("alertdialog").waitFor();
    await check("revoke dialog");
    await page.getByRole("alertdialog").getByRole("button", { name: "Revoke token" }).click();
    await expect(page.getByRole("button", { name: `Revoke: ${name}` })).toHaveCount(0);

    await page.goto("/settings/audit");
    await page.getByRole("list", { name: "Audit log" }).getByRole("listitem").first().waitFor();
    await check("audit log");
    expect(all).toEqual([]);
  });
}
