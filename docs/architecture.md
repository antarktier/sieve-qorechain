# Architecture

The React terminal and applications embedding `@sieve/sdk` run the same client engine. Diana stores the append-only ciphertext log and the current and historical state roots. An offline script packages a signed checkpoint for static delivery. The browser replays it and reads subsequent publications directly from Diana.

| Component                   | Implementation                                                                                                                                                          |
| --------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Client cryptographic engine | `packages/core/src/{keys,records}.ts` and `packages/sdk/src/{account,identity,client}.ts` derive keys, protect records and sign updates.                                |
| Encrypted storage           | The registry emits encrypted updates and recipient envelopes. `dianaApi` replays those updates in memory.                                                               |
| Search and indexing         | `search.ts` derives HMAC-SHA-256 search tokens and masks posting IDs. `writer.ts` maintains sorted posting lists on writes.                                             |
| Authenticated queries       | `authdb.ts` builds Merkle paths, proves the length and contents of posting lists, and constructs adjacent-neighbor proofs for missing tokens.                           |
| Commitment registry         | `SieveRegistry` verifies the writer, state signature, publication signature, previous root and version. It applies owner-signed writer changes in the same transaction. |
| Developer interface         | `SieveClient` and `DatabaseSession` expose schema, CRUD, search, verification and key operations.                                                                       |

## Publishing and search

A write reads the current committed state, encrypts a mutation, recomputes the record and index roots, and signs a new state commitment. A second signature binds the compressed publication and any writer changes. A single EVM transaction advances the head and emits the encrypted payload. Competing writers that use the same previous root must reload and prepare a fresh mutation after one is accepted.

An epoch key expands into independent record and index keys using HKDF-SHA-256. XChaCha20-Poly1305 binds each encrypted record to its database, collection, record ID, revision and epoch. The encrypted schema lives in the reserved `_schema` collection. Search uses normalized exact values or Unicode-aware case-folded words. The query engine answers in memory so search terms, tokens and the selected records stay in the caller's process. Exported proof bundles carry tokens and should be shared deliberately.

The verifier checks the signed state's live registry commitment, each complete posting list or absence proof, and each referenced record's membership. For multiple conditions it intersects the verified lists. A recipient queries the epochs they can decrypt. The owner can rotate keys and remove a recipient from future envelopes, while records retain the epochs they were written under.

The initial snapshot accelerates replay. Its per-publication signatures protect payloads and key envelopes, and an independent RPC lookup protects against serving an old head. See the [threat model](threat-model.md) for discovery availability and confidentiality limits.
