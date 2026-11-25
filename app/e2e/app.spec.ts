import { mkdir, readFile } from "node:fs/promises";
import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";

const api = `http://127.0.0.1:${process.env.SIEVE_E2E_API_PORT ?? "28931"}`;
const shots = process.env.SIEVE_SCREENSHOTS;

const routes = [
  ["/", "Databases"],
  ["/records", "Records"],
  ["/query", "Query"],
  ["/access", "Access"],
  ["/history", "Version history"],
  ["/commitments", "Commitments and proofs"],
  ["/performance", "Performance"],
  ["/keys", "Keys"],
] as const;

async function choose(page: Page, label: string, option: string) {
  await page.getByRole("combobox", { name: label }).click();
  await page.getByRole("option", { name: option }).click();
}

async function audit(page: Page, name: string) {
  const result = await new AxeBuilder({ page })
    .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"])
    .analyze();
  const bad = result.violations.filter((v) => v.impact === "serious" || v.impact === "critical");
  expect(
    bad.map((v) => `${name}: ${v.id} ${v.nodes.map((n) => n.target.join(" ")).join(", ")}`),
  ).toEqual([]);
}

async function createKeys(page: Page, label: string) {
  await page.goto("/keys");
  await page.getByLabel("Display name").fill(label);
  await page.getByRole("button", { name: "Create keys" }).click();
  await expect(page.getByRole("heading", { name: label })).toBeVisible();
}

test("owner creates, writes, queries with proofs, shares, revokes and detects tampering", async ({
  page,
  browser,
}) => {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  if (shots) await mkdir(shots, { recursive: true });

  await page.goto("/");
  await expect(page.getByText("LOCAL DEVNET · NO CHAIN")).toBeVisible();
  await createKeys(page, "Ada Owner");

  await page.goto("/");
  await page.getByLabel("Database name").fill("clinic");
  await page.getByLabel("First collection").fill("patients");
  await page.getByLabel("Field 1", { exact: true }).fill("ward");
  await page.getByRole("button", { name: "Add searchable field" }).click();
  await page.getByLabel("Field 2", { exact: true }).fill("notes");
  await choose(page, "Field 2 match", "Keywords");
  await page.getByRole("button", { name: "Create database" }).click();
  await expect(page.getByRole("status").filter({ hasText: "Created clinic" })).toBeVisible({
    timeout: 30_000,
  });
  await expect(page.getByRole("list", { name: "Collections" })).toContainText(
    "ward (exact), notes (keywords)",
  );

  await page
    .getByRole("link", { name: "Records" })
    .or(page.getByRole("button", { name: "Records", exact: true }))
    .first()
    .click();
  const records = [
    ["p1", "B2", "Chest pain, stable"],
    ["p2", "B2", "Fracture of the wrist"],
    ["p3", "C1", "chest infection"],
  ];
  for (const [id, ward, notes] of records) {
    await page.getByRole("button", { name: "New record" }).click();
    await page.getByLabel("Record ID").fill(id!);
    await page.getByLabel("Field 1 value").fill(ward!);
    await page.getByLabel("Field 2 value").fill(notes!);
    await page.getByRole("button", { name: "Add field" }).click();
    await page.getByLabel("Field 3 name").fill("age");
    await choose(page, "Field 3 type", "Number");
    await page.getByLabel("Field 3 value").fill("41");
    await page.getByRole("button", { name: "Add record" }).click();
    await expect(
      page
        .getByRole("table", { name: "Records in patients" })
        .getByRole("cell", { name: id!, exact: true }),
    ).toBeVisible({ timeout: 30_000 });
  }
  await expect(page.getByRole("heading", { name: "3 records" })).toBeVisible();

  await page.getByRole("button", { name: "Edit p2" }).click();
  await page.getByLabel("Field 2 value").fill("C1");
  const wardInput = page.getByLabel("Field 2 value");
  await expect(wardInput).toHaveValue("C1");
  await page.getByRole("button", { name: "Save changes" }).click();
  await expect(page.getByRole("heading", { name: "3 records" })).toBeVisible({ timeout: 30_000 });

  await page.goto("/query");
  await page.getByLabel("Condition 1 value").fill("chest");
  await choose(page, "Condition 1 field", "notes · keywords");
  await page.getByRole("button", { name: "Run verified query" }).click();
  await expect(page.getByText("Complete and authentic")).toBeVisible({ timeout: 30_000 });
  await expect(page.getByRole("heading", { name: "2 matches" })).toBeVisible();
  await page.getByRole("button", { name: "Add condition" }).click();
  await page.getByLabel("Condition 2 value").fill("B2");
  await page.getByRole("button", { name: "Run verified query" }).click();
  await expect(page.getByRole("heading", { name: "1 match" })).toBeVisible({ timeout: 30_000 });
  if (shots) await page.screenshot({ path: `${shots}/query-result-desktop.png`, fullPage: true });
  const [download] = await Promise.all([
    page.waitForEvent("download"),
    page.getByRole("button", { name: "Export proof bundle" }).click(),
  ]);
  const bundle = await readFile((await download.path())!, "utf8");
  expect(JSON.parse(bundle).kind).toBe("sieve-proof-bundle-v1");

  await page.goto("/commitments");
  await expect(page.getByText("Service matches commitment")).toBeVisible({ timeout: 30_000 });
  await page.getByLabel("Proof bundle JSON").fill(bundle);
  await page.getByRole("button", { name: "Verify proof" }).click();
  await expect(page.getByText("Matches the latest commitment")).toBeVisible({ timeout: 30_000 });
  await page.getByRole("button", { name: "Check integrity" }).click();
  await expect(page.getByRole("status").filter({ hasText: "Verified 3 records" })).toBeVisible({
    timeout: 30_000,
  });
  const tampered = JSON.parse(bundle);
  tampered.answer.tokens[0].entries.pop();
  await page.getByLabel("Proof bundle JSON").fill(JSON.stringify(tampered));
  await page.getByRole("button", { name: "Verify proof" }).click();
  await expect(page.getByRole("alert")).toContainText("Proof rejected");

  await page.goto("/history");
  await expect(page.getByText("Every version verified")).toBeVisible({ timeout: 30_000 });

  // A second person in a separate browser profile.
  const other = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const reader = await other.newPage();
  await createKeys(reader, "Ben Reader");
  const [cardFile] = await Promise.all([
    reader.waitForEvent("download"),
    reader.getByRole("button", { name: "Download card" }).click(),
  ]);
  const card = await readFile((await cardFile.path())!, "utf8");

  await page.goto("/access");
  await page.getByLabel("Recipient card").fill(card);
  await page.getByRole("button", { name: "Grant access" }).click();
  await expect(page.getByRole("status").filter({ hasText: "Granted Ben Reader" })).toBeVisible({
    timeout: 30_000,
  });

  await reader.goto("/");
  await reader.getByRole("button", { name: "Open clinic" }).click();
  await reader.goto("/records");
  await expect(reader.getByRole("heading", { name: "3 records" })).toBeVisible({ timeout: 30_000 });
  await expect(reader.getByRole("button", { name: "New record" })).toHaveCount(0);

  await page.getByRole("button", { name: "Revoke Ben Reader" }).click();
  await page.getByRole("button", { name: "Revoke and rotate key" }).click();
  await expect(page.getByRole("status").filter({ hasText: "Revoked Ben Reader" })).toBeVisible({
    timeout: 30_000,
  });
  await expect(page.getByText("Revoked in v")).toBeVisible();
  await other.close();

  // The service turns malicious.
  await page.request.post(`${api}/__test/attack`, { data: { omitRecord: true } });
  await page.goto("/records");
  await expect(page.getByRole("alert")).toContainText("omitted record", { timeout: 30_000 });
  await page.request.post(`${api}/__test/attack`, { data: { omitRecord: false, rollback: true } });
  await page.goto("/records");
  await expect(page.getByRole("alert")).toContainText("Rollback detected", { timeout: 30_000 });
  await page.request.post(`${api}/__test/attack`, { data: { rollback: false } });

  for (const [path, title] of routes) {
    await page.goto(path);
    await expect(page.getByRole("heading", { level: 1, name: title })).toBeVisible();
    await page.waitForLoadState("networkidle");
    await audit(page, path);
    if (shots)
      await page.screenshot({
        path: `${shots}/${path === "/" ? "databases" : path.slice(1)}-desktop.png`,
        fullPage: true,
      });
  }
  await page.setViewportSize({ width: 390, height: 844 });
  for (const [path, title] of routes) {
    await page.goto(path);
    await expect(page.getByRole("heading", { level: 1, name: title })).toBeVisible();
    await page.waitForLoadState("networkidle");
    await audit(page, `${path} mobile`);
    if (shots)
      await page.screenshot({
        path: `${shots}/${path === "/" ? "databases" : path.slice(1)}-mobile.png`,
        fullPage: true,
      });
  }
  await page.emulateMedia({ colorScheme: "dark" });
  await page.setViewportSize({ width: 1440, height: 900 });
  for (const [path] of routes) {
    await page.goto(path);
    await page.waitForLoadState("networkidle");
    await audit(page, `${path} dark`);
  }
  if (shots)
    (await page.goto("/query"),
      await page.screenshot({ path: `${shots}/query-dark-desktop.png`, fullPage: true }));
  expect(errors).toEqual([]);
});
