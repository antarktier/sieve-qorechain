import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { generateMnemonic } from "@qorechain/sdk";
import { dianaAccount } from "@sieve/sdk";

export const accountsFile = "keys/sieve-accounts.json";
export const roles = ["owner", "collaborator"] as const;
export type Role = (typeof roles)[number];

export const identityFrom = dianaAccount;
export type Identity = ReturnType<typeof identityFrom>;

/** Sieve's own Diana accounts (gitignored, mode 0600). Secrets are never printed. */
export function sieveAccounts(generate = false): Record<Role, Identity> {
  if (generate && !existsSync(accountsFile)) {
    mkdirSync("keys", { recursive: true, mode: 0o700 });
    writeFileSync(
      accountsFile,
      JSON.stringify(Object.fromEntries(roles.map((r) => [r, generateMnemonic(256)]))),
      {
        flag: "wx",
        mode: 0o600,
      },
    );
  }
  if (!existsSync(accountsFile)) throw new Error("Run bun diana:accounts first");
  const mnemonics = JSON.parse(readFileSync(accountsFile, "utf8")) as Record<Role, string>;
  return Object.fromEntries(roles.map((r) => [r, identityFrom(r, mnemonics[r])])) as Record<
    Role,
    Identity
  >;
}

