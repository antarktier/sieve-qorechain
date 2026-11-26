import { mkdir, readFile } from "node:fs/promises";
import { dianaAccount } from "@sieve/sdk";
import { ownerPhrase, readerPhrase } from "./fixtures.ts";
import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";

const shots = process.env.SIEVE_SCREENSHOTS ?? "/workspace/sieve-shots";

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

async function go(page: Page, path: string) {
  const label =
    (
      { "/": "Databases", "/history": "History", "/commitments": "Commitments" } as Record<
        string,
        string
      >
    )[path] ?? routes.find(([route]) => route === path)![1];
  const compact =
    ({ "/": "Data", "/commitments": "Commit", "/performance": "Perf" } as Record<string, string>)[
      path
    ] ?? label;
  const fullButton = page.getByRole("button", { name: label, exact: true });
  await fullButton
    .or(page.getByRole("button", { name: compact, exact: true }))
    .filter({ visible: true })
    .first()
    .click();
}

async function createKeys(page: Page, label: string, phrase: string) {
  await page.getByLabel("Identity label").fill(label);
  await page.getByLabel("Diana recovery phrase").fill(phrase);
  await page.getByRole("button", { name: "Unlock identity" }).click();
  await expect(page.getByText("Native account", { exact: true })).toBeVisible();
}

test("owner creates, writes, queries with proofs, shares, revokes and detects tampering", async ({
  page,
  browser,
}) => {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  if (shots) await mkdir(shots, { recursive: true });

  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/");
  await expect(page.getByText("Local devnet (automated tests)")).toBeVisible();
  await go(page, "/keys");
  await createKeys(page, "Ada Owner", ownerPhrase);

  await go(page, "/");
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

  await go(page, "/query");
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

  await go(page, "/commitments");
  await expect(page.getByText("Matches Diana commitment")).toBeVisible({ timeout: 30_000 });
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

  await go(page, "/history");
  await expect(page.getByText("Every version verified")).toBeVisible({ timeout: 30_000 });

  // A second person in a separate browser profile.
  const other = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const reader = await other.newPage();
  await reader.goto("/keys");
  await createKeys(reader, "Ben Reader", readerPhrase);
  const [cardFile] = await Promise.all([
    reader.waitForEvent("download"),
    reader.getByRole("button", { name: "Download public recipient card" }).click(),
  ]);
  const card = await readFile((await cardFile.path())!, "utf8");

  await go(page, "/access");
  await page.getByLabel("Recipient card").fill(card);
  await page
    .getByLabel("Recipient EVM address")
    .fill(dianaAccount("Ben Reader", readerPhrase).account.address);
  await page.getByRole("button", { name: "Grant access" }).click();
  await expect(page.getByRole("status").filter({ hasText: "Granted Ben Reader" })).toBeVisible({
    timeout: 30_000,
  });

  await go(reader, "/");
  await reader.getByRole("button", { name: "Open clinic" }).click();
  await go(reader, "/records");
  await expect(reader.getByRole("heading", { name: "3 records" })).toBeVisible({ timeout: 30_000 });
  await expect(reader.getByRole("button", { name: "New record" })).toHaveCount(0);

  await page.getByRole("button", { name: "Revoke Ben Reader" }).click();
  await page.getByRole("button", { name: "Revoke and rotate key" }).click();
  await expect(page.getByRole("status").filter({ hasText: "Revoked Ben Reader" })).toBeVisible({
    timeout: 30_000,
  });
  await expect(page.getByText("Revoked in v")).toBeVisible();
  await other.close();

  for (const width of [1440, 390]) {
    await page.setViewportSize({ width, height: width === 1440 ? 900 : 844 });
    for (const theme of ["Light", "Dark"]) {
      await choose(page, "Theme", theme);
      for (const [path, title] of routes) {
        await go(page, path);
        await expect(page.getByRole("heading", { level: 1, name: title })).toBeVisible();
        await page.waitForLoadState("networkidle");
        const name = `${path === "/" ? "databases" : path.slice(1)}-${theme.toLowerCase()}-${width}`;
        await audit(page, name);
        expect(
          await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
          name,
        ).toBe(true);
        await page.screenshot({ path: `${shots}/${name}.png`, fullPage: true });
      }
    }
  }
  expect(errors).toEqual([]);
});

test("production uses Diana and verifies a live proof without keys", async ({ page }) => {
  const origin = process.env.SIEVE_RELEASE_ORIGIN ?? "http://127.0.0.1:15298";
  await page.goto(`${origin}/commitments`);
  await expect(page.getByText("Diana Testnet", { exact: true })).toBeVisible();
  await expect(page.getByText("Local devnet (automated tests)")).toHaveCount(0);
  await page.getByRole("button", { name: "Verify Diana demo proof" }).click();
  await expect(page.getByText("Matches the latest commitment")).toBeVisible({ timeout: 25_000 });
});

test("published Diana databases show the correct date and fit at all release widths", async ({
  page,
}) => {
  const origin = process.env.SIEVE_RELEASE_ORIGIN ?? "http://127.0.0.1:15298";
  await page.goto(origin);
  const databases = page.getByRole("list", { name: "Published databases" });
  const entry = databases.getByRole("listitem").filter({ hasText: "estuary-survey" });
  const open = entry.getByRole("button", { name: "Open estuary-survey" });
  await expect(entry.locator("time")).toHaveAttribute("datetime", "2026-11-26T00:55:04.000Z");
  const commitDate = await page.evaluate(() =>
    new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" }).format(
      1_795_654_504_000,
    ),
  );
  await expect(entry.locator("time")).toHaveText(commitDate);
  await mkdir(shots, { recursive: true });

  for (const [width, height] of [
    [1440, 900],
    [913, 1010],
    [390, 844],
  ] as const) {
    await page.setViewportSize({ width, height });
    for (const theme of ["Light", "Dark"]) {
      await choose(page, "Theme", theme);
      const name = `published-databases-${theme.toLowerCase()}-${width}`;
      await expect(open).toBeInViewport({ ratio: 1 });
      expect(await databases.evaluate((list) => list.scrollWidth <= list.clientWidth)).toBe(true);
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
        true,
      );
      await audit(page, name);
      await page.screenshot({ path: `${shots}/${name}.png`, fullPage: true });
    }
  }
  await open.click();
  await go(page, "/history");
  await expect(page.getByRole("cell", { name: commitDate, exact: true }).first()).toBeVisible();
});
