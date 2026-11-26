# SDK and registry reference

Import the source packages through their workspace names. `dianaApi` requires a viem public client and the deployment manifest. A publishing adapter adds a public address, a Sieve identity, and an asynchronous `send(to, calldata)` callback that returns the EVM receipt. Readers can omit the publisher.

```ts
import { createPublicClient, http } from "viem";
import { chainRegistry, dianaApi, SieveClient } from "@sieve/sdk";

const rpc = createPublicClient({ transport: http(deployment.evmRpc) });
const api = dianaApi(rpc, deployment, publisher);
const commitments = chainRegistry(await api.config(), rpc);
const client = new SieveClient(api, identity, commitments);
const database = await client.open("estuary-survey");
const result = await database.query("samples", [
  { field: "site", mode: "exact", term: "north" },
  { field: "notes", mode: "keyword", term: "eelgrass" },
]);
console.log(result.report, result.rows);
```

| Operation               | Interface                                                                                                                                      |
| ----------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------- |
| Discovery and creation  | `api.databases()`, `client.createDatabase(id, { name, indexes })`                                                                              |
| Collections and records | `database.createCollection(name, indexes)`, `database.list(collection)`, `database.write(collection, operations)`                              |
| Mutation                | `{type: "put", recordId, fields}` inserts or replaces. `{type: "delete", recordId}` removes the current record. Fields are scalar JSON values. |
| Search and proof        | `tokensFor`, `query`, `verifyBundle(text, commitments)`                                                                                        |
| Versions and integrity  | `api.versions(id)`, `api.manifest(id, version?)`, `api.stats(id)`, `client.trustedHead(id)`                                                    |
| Identity and access     | `dianaAccount`, `recipientCardOf`, `hasRegisteredKey`, `grant`, `revoke`, `rotate`                                                             |

Before a grant, check that the recipient card's signing key matches their possession-proven Diana address with `hasRegisteredKey`. An owner can grant reader or writer permissions. The genesis owner manages the writer set. Proof bundles disclose their search tokens and matching record IDs to recipients.

```sh
bun packages/sdk/src/cli.ts verify app/public/demo-proof.json
bun packages/sdk/src/cli.ts history estuary-survey
```

## SieveRegistry

| Interface                                 | Behavior                                                                                                                                  |
| ----------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------- |
| `publish(publication, grants)`            | Registers version 1 or appends the next version and emits `Published`. Signature verification and grants are atomic with the root update. |
| `head(dbKey)`                             | Current version and state root. Unknown databases return version zero.                                                                    |
| `rootAt(dbKey, version)`                  | Historical root, used to verify older query proofs.                                                                                       |
| `info(dbKey)`, `isWriter(dbKey, keyHash)` | Registry metadata, owner and writer nonce, and current writer authorization.                                                              |
| `isRegisteredTo(account, pubkey)`         | Checks possession-proven ML-DSA-87 registration against Diana's PQ key-status precompile.                                                 |
| `commitMessage`, `writerMessage`          | ABI-encoded signing domains. The SDK prepends the QoreChain message prefix before signing.                                                |

Database and writer keys are Keccak-256 hashes of the UTF-8 ID and ML-DSA-87 public key, respectively. The publication signature commits to the state message followed by the Keccak-256 digests of the payload and ABI-encoded grants. A publication is limited to 256,000 compressed bytes by the contract. The public RPC may impose a lower practical request limit.
