# Sieve

Sieve is a post-quantum encrypted database with exact-match and keyword search. Clients encrypt structured records, build a keyed search index, and verify every result against QoreChain Diana. The registry authenticates writes with ML-DSA-87. QoreSeal distributes epoch keys using ML-KEM-1024 and X25519.

- [Terminal](https://sieve.antarktier.com)
- [SieveRegistry on Diana](https://explore.qore.network/address/0x3f9688fb126af9408dc63deb055a0eb136c42022) · EVM chain 9,800
- [Six-version Diana demonstration](docs/diana-demo.json)

Open **Commitments → Verify Diana demo proof** for a key-free check of the live registry. To write, unlock a dedicated Diana testnet account in **Keys** and complete the [publishing account setup](docs/deployment.md#configure-a-publishing-account).

## Run and verify

Requires Bun, Vite+, Foundry, and Chromium for the browser suite.

```sh
bun install --frozen-lockfile
bun run dev
bun run test
forge test
bun run check
bun run lint
vp fmt --check
bun run test:e2e
```

Playwright starts test-only Anvil and a separate production preview that checks the live Diana proof. It uses Chromium and axe-core. Generate a release with `bun run snapshot` and `bun run build`, then follow the [assets-only deployment instructions](docs/deployment.md).

## Documentation

[Architecture](docs/architecture.md) · [SDK and contract reference](docs/reference.md) · [Threat model](docs/threat-model.md) · [Evaluation](docs/evaluation.md) · [Design](docs/DESIGN.md)

Apache-2.0 · Built for QoreChain Build Before Q-Day.
