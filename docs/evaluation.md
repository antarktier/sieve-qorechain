# Evaluation

Run `bun scripts/evaluate.ts` from the repository root to regenerate the [measurements](evaluation.json). The workload inserts records in memory and searches an exact field with 20 equally sized buckets. Each size runs 40 searches and discards the first five. Latency covers local proof generation and verification, excluding RPC and browser rendering.

| Records | Matches per query | Build (ms) | Answer p50 (ms) | Verify p50 (ms) | Record ciphertext (B) | Postings (B) |
| ------: | ----------------: | ---------: | --------------: | --------------: | --------------------: | -----------: |
|     100 |                 5 |      49.10 |            1.75 |            0.19 |                 6,800 |       36,300 |
|     500 |                25 |     111.93 |            9.91 |            0.88 |                34,385 |      181,500 |
|   1,000 |                50 |     228.99 |           20.83 |            1.84 |                68,870 |      363,000 |

The generated indexes expose 24 distinct tags at each size. The largest visible lists have 66, 333 and 666 entries, respectively. Repeating a search in the same scope produces the same tag. The sampled field and epoch changes produced different tags. The browser sends no query tokens to the RPC.

The [Diana demonstration](diana-demo.json) records all six versions and their transaction IDs. It exercises encrypted insertion, exact and keyword search with an AND query, proof verification, a registered collaborator's edit and deletion, and revocation followed by a new-epoch write. The revoked collaborator could still query old-epoch records.

Forge covers signature scope, writer authorization, registration, link and version checks. Vite+ covers cryptographic vectors, Merkle proof properties, concurrent updates, malformed responses, and epoch changes. Playwright covers the browser workflow on Anvil and proof verification against Diana from a production build. Anvil emulates the precompile ABI for automated tests.
