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

`SignedUpdate = { dbId, state: WireState, mutation: WireMutation, members?: Member[], envelopes?: KeyEnvelope[], signer: hex(ML-DSA-87 pubkey), signature: hex }`
signature = ML-DSA-87 over `qorechain-msg-v1|qorechain-diana|sieve/v1/update|` + hex(stateRoot(state)).

`Commit = { version, stateRoot, txHash?, blockNumber? }`
