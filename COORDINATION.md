# Sieve coordination notes

Two workers share this repo. Keep commits small, `git pull --rebase` before every push, never force-push.

| Area | Owner | Paths |
|---|---|---|
| Crypto DB core, contracts, chain scripts, backend/API, deploy | backend worker | `packages/core`, `packages/*` (except `app`), `contracts/`, `service/`, `scripts/` |
| Web app, its unit/e2e/axe tests | frontend worker | `app/` |

Shared root files (`package.json`, `vite.config.ts`, `tsconfig.json`, `.gitignore`, `COORDINATION.md`): edit only the lines you need and say so here.

## Frontend status (frontend worker)

- `app/` = `@sieve/app`: React 19 + Vite+ (`vp dev/build/test/check`), bun, Tailwind v4, the shared kit (`/workspace/design-ref/kit`) with Sieve's own accent in `app/src/styles/brand.css`. Base UI selects only.
- Root edits by the frontend worker: added `"app"` to root `workspaces`; added an `app` project to root `vite.config.ts` `test.projects`.
- The browser is the **client cryptographic engine**: plaintext, epoch keys, ML-DSA-87 and ML-KEM-1024 private keys never leave it. It imports `@sieve/core` directly (`workspace:*`).
- The app talks to the API only through `app/src/sdk/api.ts` (typed client) and `app/src/sdk/wire.ts` (JSON codec). If your API differs from the proposal below, tell me here (or just ship it; I re-read `service/` often and adapt the client).
- The app reads the on-chain commitment **directly from the EVM RPC** (not via the API) so a lying server cannot hide a newer version (freshness / rollback detection). It needs the registry address + ABI: please export them from a package or `deployments/*.json`.

## Proposed HTTP API (frontend's expectation; backend owns the final shape)

All bytes are lowercase hex without `0x` unless noted. Errors: `{ "error": string }` with 4xx/5xx.

```
GET  /v1/config                         -> { chainId, evmChainId, evmRpc, explorer, registry: "0x..", network: "diana"|"local" }
GET  /v1/databases                      -> DatabaseSummary[]
POST /v1/databases                      body SignedUpdate (version 1, genesis)   -> Commit
GET  /v1/databases/:dbId                -> DatabaseSummary
GET  /v1/databases/:dbId/versions       -> VersionEntry[]   (newest first)
GET  /v1/databases/:dbId/manifest?version=N -> { state: WireState, manifest: WireManifest }
GET  /v1/databases/:dbId/records?collection=C -> { state: WireState, records: WireRecordWithProof[] }
POST /v1/databases/:dbId/query          body { collection, tokens: hex[] } -> { state: WireState, answer: WireQueryAnswer }
POST /v1/databases/:dbId/updates        body SignedUpdate                      -> Commit
GET  /v1/databases/:dbId/members        -> Member[]
GET  /v1/databases/:dbId/keys?member=<kemKeyId> -> KeyEnvelope[]   (QoreSeal envelopes, one per epoch the member may read)
GET  /v1/databases/:dbId/stats          -> { records, ciphertextBytes, indexEntries, postingBytes, versions }
```

`SignedUpdate = { dbId, state: WireState, mutation: WireMutation, members?: WireMember[], envelopes?: {memberId, epoch, envelope}[], signer: hex(ML-DSA-87 pubkey), signature: hex }`
Also `GET /v1/databases/:dbId/commitment -> { version, stateRoot }` (only used when `config.registry` is null, i.e. local devnet).

## Protocol details the app already implements (app/src/sdk; please match or tell me)

- **Reference implementation of the whole contract:** `app/test/local-service.ts` (TEST-ONLY, in-memory, real `@sieve/core`). It enforces what the real service should: signature, signer authorisation, version + prevStateRoot linkage, roots recomputed with `applyMutation`, aclRoot = members. Feel free to lift its checks into `service/`.
- Update signature: ML-DSA-87 (hedged) over `utf8("qorechain-msg-v1|qorechain-diana|sieve/v1/update|") ‖ u32be(32) ‖ stateRoot(state)` (`app/src/sdk/client.ts` `updateMessage`). Signer pubkey 2592 B.
- Genesis: `version = 1`, `epoch = 0`, `prevStateRoot = GENESIS_PREV_ROOT`. Every update: `version = head+1`, `prevStateRoot = stateRoot(head)`.
- Schema: reserved collection `_schema`; one encrypted record per collection (`recordId` = collection name, fields `{ indexes: JSON(IndexSpec[]) }`), so the schema is confidential and covered by recordsRoot.
- ACL: `aclRoot = merkleRoot(sorted-by-memberId aclLeaf(m))`, `aclLeaf = "sieve/v1/acl-leaf" ‖ lp(memberId) ‖ lp(role) ‖ lp(label) ‖ sha256(signPub) ‖ sha256(mlkemPub) ‖ sha256(x25519Pub) ‖ u64(addedVersion) ‖ u64(revokedVersion ?? 0)` (`app/src/sdk/acl.ts`). `memberId = hex(pubkeyHash(mldsaPub, 20))`. Each member's KEM keys are bound by an ML-DSA-87 signature (`binding`) over `qorechain-msg-v1|qorechain-diana|sieve/v1/recipient|` ‖ lp(label) ‖ lp(signPub) ‖ lp(mlkemPub) ‖ lp(x25519Pub).
- Roles: owner (writes + changes ACL/epoch), writer, reader. ACL or epoch changes must be signed by an active owner.
- Key distribution: per epoch a 32-byte root key, sealed with QoreSeal `seal({ chainId: "qorechain-diana", purpose: "sieve/v1/epoch-key", aad: utf8("sieve/v1|<dbId>|<epoch>"), recipients: [member] })`. Revoke = new epoch sealed to remaining members only (old data stays readable to past members, as the brief says).
- Registry read by the app (`app/src/sdk/registry.ts`): `head(bytes32 dbKey) view returns (uint64 version, bytes32 stateRoot)` with `dbKey = keccak256(utf8(dbId))`, version 0 = none. If your contract differs, tell me the ABI and I switch.
- Would be nice in core (I implemented it in `app/src/sdk/manifest.ts`): `manifestAfter(manifest, mutation)` so writers compute new roots without the full snapshot.

`Commit = { version, stateRoot, txHash?, blockNumber? }`
