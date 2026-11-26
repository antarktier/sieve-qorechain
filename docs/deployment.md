# Deployment

## Configure a publishing account

Use a dedicated Diana testnet account. In **Keys**, unlock an existing recovery phrase or generate a fresh account and download the recovery phrase. Fund the displayed native address using the Diana faucet. Keep the recovery file outside version control.

```sh
mkdir -p keys
chmod 700 keys
chmod 600 keys/recovery.txt
bun scripts/configure.ts status keys/recovery.txt
bun scripts/configure.ts authorize keys/recovery.txt
```

The second command registers an unregistered ML-DSA-87 key with proof of possession and opens a scoped EVM window for the registry. It signs locally using the recovery file. Run it again when transaction, block, or fee allowance is exhausted. The browser submits signed EVM publications directly to the public Diana RPC.

For a fresh registry deployment, generate demo identities with `bun run diana accounts`, fund their addresses, and run `bun run diana register`, `forge build`, `bun run diana deploy`, and `bun run diana windows`. `bun scripts/demo.ts <database-id>` publishes sample records, verifies queries, and exercises writer grant and revocation. The contract address and deployment transaction appear in `deployments/diana.json`.

## Assets-only Worker

```sh
bun run snapshot
bun run build
bun scripts/cf-payload.ts session
```

1. Execute `out/cf/1-session.js` in the authenticated Cloudflare API runner. Save its returned session JSON as `out/cf/session-result.json` with mode 0600.
2. Set `CLOUDFLARE_ACCOUNT_ID` to the runner account. Run `bun scripts/cf-payload.ts upload out/cf/session-result.json` on the build machine. It uploads Cloudflare's requested asset buckets and saves a mode-0600 completion credential.
3. Run `bun scripts/cf-payload.ts deploy` and execute `out/cf/3-deploy.js` in the runner. The payload deploys `sieve`, disables workers.dev and previews, clears schedules, and attaches `sieve.antarktier.com`.
4. Check `curl -I https://sieve.antarktier.com/` and load **Commitments → Verify Diana demo proof**. Check the Worker subdomain settings in the runner response.

The Worker serves only static assets with SPA fallback. Snapshot generation is offline. Encryption, validation, search, and Diana RPC calls run in the browser.
