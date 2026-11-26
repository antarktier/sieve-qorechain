import { statSync } from "node:fs";
import { dianaAccount, type DianaDeployment } from "@sieve/sdk";
import {
  nativeBalance,
  openRegistryWindow,
  pqStatus,
  registration,
  requireRegistered,
  sendNative,
} from "./native.ts";

try {
  const [command, file, ...extra] = Bun.argv.slice(2);
  if ((command !== "status" && command !== "authorize") || !file || extra.length) {
    throw new Error("Usage: bun scripts/configure.ts status|authorize keys/recovery.txt");
  }
  if ((statSync(file).mode & 0o077) !== 0) throw new Error("Set recovery file permissions to 0600");
  const identity = dianaAccount("Publisher", await Bun.file(file).text());
  console.log(identity.bech32, identity.account.address);
  const status = await pqStatus(identity);
  if (command === "status") {
    console.log(
      "Balance (uqor)",
      String(await nativeBalance(identity)),
      "possession proven",
      status.possessionProven,
    );
  } else {
    if (!status.registered)
      console.log("Registration", await sendNative(identity, registration(identity), 0n, false));
    await requireRegistered(identity);
    const { registry }: DianaDeployment = await Bun.file("deployments/diana.json").json();
    console.log("Registry-scoped EVM window", await openRegistryWindow(identity, [registry]));
  }
} catch (error) {
  console.error(error instanceof Error ? error.message.split("\n")[0] : "Account setup failed");
  process.exitCode = 1;
}
