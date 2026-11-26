import { blake3 } from "@noble/hashes/blake3.js";
import { readdir, readFile, mkdir, rm, writeFile } from "node:fs/promises";
import { extname, join } from "node:path";

const dist = "app/dist";
const out = "out/cf";
const limit = 1_400_000;
const completionPath = join(out, "completion-jwt");
const scriptPath = "`/accounts/${accountId}/workers/scripts/sieve`";
const jsonHeaders = '{ "Content-Type": "application/json" }';

async function* assetPaths(directory: string): AsyncGenerator<string> {
  const entries = await readdir(join(dist, directory), { withFileTypes: true });
  for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) yield* assetPaths(path);
    else if (entry.isFile() && !path.endsWith(".map")) yield path;
  }
}

async function* assets() {
  for await (const path of assetPaths("")) {
    const file = join(dist, path);
    const bytes = await readFile(file);
    const base64 = bytes.toString("base64");
    // Wrangler hashes the base64 text followed by the extension without its dot.
    const hash = Buffer.from(blake3(Buffer.from(base64 + extname(path).slice(1))))
      .toString("hex")
      .slice(0, 32);
    yield { path: "/" + path, hash, size: bytes.length, base64, type: Bun.file(file).type };
  }
}

async function write(name: string, source: string, privateFile = false) {
  const size = Buffer.byteLength(source);
  if (size >= limit) throw new Error(`${name} is ${size} bytes, exceeding the payload limit`);
  const path = join(out, name);
  if (privateFile) await writePrivate(path, source);
  else await Bun.write(path, source, { createPath: true });
  console.log(`${path} ${size} bytes`);
}

async function writePrivate(path: string, content: string) {
  await mkdir(out, { recursive: true });
  await rm(path, { force: true });
  await writeFile(path, content, { mode: 0o600, flag: "wx" });
}

async function buildManifest(files: AsyncIterable<{ path: string; hash: string; size: number }>) {
  const manifest: Record<string, { hash: string; size: number }> = {};
  for await (const { path, hash, size } of files) manifest[path] = { hash, size };
  if (!manifest["/index.html"])
    throw new Error("Build app/dist before generating a session payload");
  return manifest;
}

const responseSource = `  async function readResult(response) {
    const status = response?.status ?? "";
    const text = typeof response === "string" ? response :
      typeof response?.text === "function" ? await response.text() : JSON.stringify(response);
    let data;
    try {
      data = JSON.parse(text);
    } catch {
      return { error: status + (text ?? "").slice(0, 200) };
    }
    if (response?.ok === false || status >= 400 || data?.success === false || typeof data !== "object" || data === null || !("result" in data))
      return { error: status + text.slice(0, 200) };
    return { result: data.result };
  }
`;

const requestSource = `${responseSource}  async function request(options) {
    try {
      return await readResult(await cloudflare.request(options));
    } catch (error) {
      return { error: String(error).slice(0, 200) };
    }
  }
`;

function sessionSource(manifest: Awaited<ReturnType<typeof buildManifest>>) {
  return `  const session = await request({
    method: "POST",
    path: ${scriptPath} + "/assets-upload-session",
    headers: ${jsonHeaders},
    body: ${JSON.stringify(JSON.stringify({ manifest }))},
  });
  if ("error" in session) return session;
  const { jwt, buckets = [] } = session.result ?? {};
  if (typeof jwt !== "string" || !jwt || !Array.isArray(buckets) ||
      !buckets.every(bucket => Array.isArray(bucket) && bucket.every(hash => typeof hash === "string")))
    return { error: "Invalid asset upload session" };
`;
}

async function session() {
  const manifest = await buildManifest(assets());
  await write(
    "1-session.js",
    `async () => {
${requestSource}${sessionSource(manifest)}  return { jwt, buckets };
}
`,
  );
}

async function upload(file: string) {
  const { jwt, buckets }: { jwt: unknown; buckets: unknown } = await Bun.file(file).json();
  if (
    typeof jwt !== "string" ||
    !jwt ||
    !Array.isArray(buckets) ||
    !buckets.every(
      (bucket) =>
        Array.isArray(bucket) &&
        bucket.every((hash) => typeof hash === "string" && /^[a-f0-9]{32}$/.test(hash)),
    )
  ) {
    throw new Error("Expected a session result with jwt and buckets");
  }

  await rm(completionPath, { force: true });
  let completion: unknown = jwt;
  if (buckets.length) {
    const accountId = Bun.env.CLOUDFLARE_ACCOUNT_ID;
    if (!accountId || !/^[a-f0-9]{32}$/i.test(accountId)) {
      throw new Error("Set CLOUDFLARE_ACCOUNT_ID to the runner's account ID");
    }
    const needed = new Set<string>(buckets.flat());
    const parts = new Map<string, Blob>();
    for await (const { hash, base64, type } of assets()) {
      if (needed.has(hash)) parts.set(hash, new Blob([base64], { type }));
    }
    for (const hash of needed) {
      if (!parts.has(hash))
        throw new Error(`Missing asset ${hash} in app/dist. Generate a session for this build.`);
    }
    for (const [index, bucket] of buckets.entries()) {
      const form = new FormData();
      for (const hash of bucket) form.append(hash, parts.get(hash)!, hash);
      const response = await fetch(
        `https://api.cloudflare.com/client/v4/accounts/${accountId}/workers/assets/upload?base64=true`,
        { method: "POST", headers: { Authorization: `Bearer ${jwt}` }, body: form },
      );
      const data = await response.json().catch(() => null);
      if (!response.ok || data?.success !== true) {
        throw new Error(`Asset upload bucket ${index + 1} failed (HTTP ${response.status})`);
      }
      completion = data.result?.jwt;
    }
  }
  if (typeof completion !== "string" || !completion.trim()) {
    throw new Error("Cloudflare did not return a completion JWT");
  }
  await writePrivate(completionPath, completion);
  console.log("completion jwt saved");
}

function deploySource() {
  const metadata = {
    compatibility_date: "2026-06-01",
    assets: { config: { not_found_handling: "single-page-application" } },
    bindings: [],
  };
  return `  const metadata = ${JSON.stringify(metadata)};
  metadata.assets.jwt = jwt;
  const path = ${scriptPath};
  const body = new FormData();
  body.set("metadata", JSON.stringify(metadata));
  const script = await request({ method: "PUT", path, body });
  if ("error" in script) return script;
  const subdomain = await request({
    method: "POST",
    path: path + "/subdomain",
    headers: ${jsonHeaders},
    body: JSON.stringify({ enabled: false, previews_enabled: false }),
  });
  if ("error" in subdomain) return subdomain;
  const schedules = await request({
    method: "PUT",
    path: path + "/schedules",
    headers: ${jsonHeaders},
    body: "[]",
  });
  if ("error" in schedules) return schedules;
  const domain = await request({
    method: "PUT",
    path: \`/accounts/\${accountId}/workers/domains\`,
    headers: ${jsonHeaders},
    body: JSON.stringify({
      hostname: "sieve.antarktier.com",
      service: "sieve",
      zone_id: "b2e7987b6be2dbfb7ff0d0d8953e8d9d",
      environment: "production",
    }),
  });
  if ("error" in domain) return domain;
  return { script: script.result, subdomain: subdomain.result, schedules: schedules.result, domain: domain.result };
`;
}

async function deploy() {
  const jwt = (await Bun.file(completionPath).text()).trim();
  if (!jwt) throw new Error("Missing completion JWT");
  await write(
    "3-deploy.js",
    `async () => {
${requestSource}  const jwt = ${JSON.stringify(jwt)};
${deploySource()}}
`,
    true,
  );
}

const [command = "session", argument, ...extra] = Bun.argv.slice(2);
if (extra.length) throw new Error("Too many arguments");
if (command === "session" && argument === undefined) await session();
else if (command === "upload" && argument) await upload(argument);
else if (command === "deploy" && argument === undefined) await deploy();
else
  throw new Error(
    "Usage: bun scripts/cf-payload.ts [session | upload <session-result.json> | deploy]",
  );
