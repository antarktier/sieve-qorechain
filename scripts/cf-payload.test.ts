import { blake3 } from "@noble/hashes/blake3.js";
import { expect, test } from "vite-plus/test";
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { runInNewContext } from "node:vm";

const account = "0".repeat(32);
const script = fileURLToPath(new URL("./cf-payload.ts", import.meta.url));
const hash = (content: string, ext: string) =>
  Buffer.from(blake3(Buffer.from(Buffer.from(content).toString("base64") + ext)))
    .toString("hex")
    .slice(0, 32);

test("uploads complete buckets from Bun and generates the runner deploy payload", async () => {
  const cwd = await mkdtemp(join(tmpdir(), "sieve-cf-"));
  try {
    await mkdir(join(cwd, "app/dist"), { recursive: true });
    const files = [
      ["index.html", "index", "html"],
      ["app.js", "javascript", "js"],
      ["style.css", "css", "css"],
    ] as const;
    for (const [name, content] of files) await writeFile(join(cwd, "app/dist", name), content);
    const [index, app, style] = files.map(([, content, ext]) => hash(content, ext));
    const buckets = [[index, app], [style]];
    await writeFile(join(cwd, "session.json"), JSON.stringify({ jwt: "upload-secret", buckets }));
    await writeFile(
      join(cwd, "preload.ts"),
      `
      import assert from "node:assert/strict";
      const expected = ${JSON.stringify(buckets)};
      const content = ${JSON.stringify(Object.fromEntries(files.map(([, text, ext]) => [hash(text, ext), Buffer.from(text).toString("base64")])))};
      let calls = 0;
      globalThis.fetch = async (url, init) => {
        assert.equal(url, "https://api.cloudflare.com/client/v4/accounts/${account}/workers/assets/upload?base64=true");
        assert.equal(init.method, "POST");
        assert.equal(new Headers(init.headers).get("Authorization"), "Bearer upload-secret");
        const bucket = expected[calls++];
        assert.deepEqual([...init.body.keys()], bucket);
        for (const hash of bucket) {
          const file = init.body.get(hash);
          assert.equal(file.name, hash);
          assert.ok(file.type);
          assert.equal(await file.text(), content[hash]);
        }
        if (process.env.FAIL_UPLOAD) return new Response("upload-secret", { status: 401 });
        return Response.json({ success: true, result: calls === expected.length ? { jwt: "completion-secret" } : {} });
      };
    `,
    );
    const run = (...args: string[]) => spawnSync("bun", args, { cwd });
    const upload = (fail = false) =>
      spawnSync("bun", ["--preload", "./preload.ts", script, "upload", "session.json"], {
        cwd,
        env: { ...process.env, CLOUDFLARE_ACCOUNT_ID: account, FAIL_UPLOAD: fail ? "1" : "" },
      });
    expect(run(script, "session").status).toBe(0);
    const sessionSource = await readFile(join(cwd, "out/cf/1-session.js"), "utf8");
    const session = await runInNewContext(`(${sessionSource})()`, {
      accountId: account,
      cloudflare: {
        request(options: { path: string; body: string }) {
          expect(options.path).toBe(
            `/accounts/${account}/workers/scripts/sieve/assets-upload-session`,
          );
          expect(JSON.parse(options.body).manifest["/index.html"]).toEqual({
            hash: index,
            size: 5,
          });
          return { result: { jwt: "upload-secret", buckets } };
        },
      },
    });
    expect(session).toEqual({ jwt: "upload-secret", buckets });

    const uploaded = upload();
    expect(uploaded.stderr.toString()).toBe("");
    expect(uploaded.status).toBe(0);
    expect(uploaded.stdout.toString()).toBe("completion jwt saved\n");
    const completion = join(cwd, "out/cf/completion-jwt");
    expect((await stat(completion)).mode & 0o777).toBe(0o600);
    expect(await readFile(completion, "utf8")).toBe("completion-secret");

    expect(run(script, "deploy").status).toBe(0);
    const deploySource = await readFile(join(cwd, "out/cf/3-deploy.js"), "utf8");
    const paths: string[] = [];
    const root = `/accounts/${account}/workers/scripts/sieve`;
    await runInNewContext(`(${deploySource})()`, {
      accountId: account,
      FormData,
      cloudflare: {
        request({ path, body }: { path: string; body: FormData }) {
          paths.push(path);
          if (path === root) {
            const metadata = body.get("metadata");
            if (typeof metadata !== "string") throw new Error("Missing deploy metadata");
            expect(JSON.parse(metadata).assets.jwt).toBe("completion-secret");
          }
          return { result: null };
        },
      },
    });
    expect(paths).toEqual([
      root,
      root + "/subdomain",
      root + "/schedules",
      `/accounts/${account}/workers/domains`,
    ]);

    const failed = upload(true);
    expect(failed.status).not.toBe(0);
    expect(failed.stderr.toString()).toContain("HTTP 401");
    expect(failed.stderr.toString()).not.toContain("upload-secret");
    await expect(stat(completion)).rejects.toMatchObject({ code: "ENOENT" });

    await writeFile(
      join(cwd, "session.json"),
      JSON.stringify({ jwt: "cached-secret", buckets: [] }),
    );
    expect(upload().stdout.toString()).toBe("completion jwt saved\n");
    expect(await readFile(completion, "utf8")).toBe("cached-secret");
  } finally {
    await rm(cwd, { recursive: true, force: true });
  }
});
