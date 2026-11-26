# Threat model

Sieve trusts the user's browser or SDK host, the installed release code, and the Diana chain used by its independent commitment reader. The trust model assumes a correct latest-head RPC response. Someone in control of both the client and its trusted RPC can substitute data or withhold updates. Availability depends on the chain serving publication logs and the client having sufficient memory to replay them.

| Scenario                                   | Check or limitation                                                                                                                                                                                            |
| ------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Ciphertext replacement or replay           | XChaCha20-Poly1305 associated data and the authenticated record leaf bind the record identity and revision.                                                                                                    |
| Missing results                            | The index leaf commits to the entire posting list and length. Neighbor proofs establish absence and each listed record needs its inclusion proof.                                                              |
| Stale data                                 | An independent lookup compares the claimed version and root with the latest registry head. Historical proof bundles explicitly verify against their historical root.                                           |
| Unauthorized writes                        | Diana checks the active ML-DSA-87 signer, its proof-of-possession registration, the previous root, and the exact next version.                                                                                 |
| Forged recipient cards or envelopes        | The card binds ML-KEM and X25519 keys to an ML-DSA signing key. The terminal checks the possession-proven Diana account before sharing. QoreSeal authenticates envelopes with database and epoch context.      |
| Revoked recipient                          | Rotation excludes the recipient from new envelopes. Past keys, ciphertext and plaintext they obtained remain available to them.                                                                                |
| Malicious authorized writer                | Writers can cause denial of service by signing invalid or badly indexed mutations. Replay detects invalid structure and ACL changes, but a proof only guarantees completeness relative to the committed index. |
| Compromised client or lost recovery phrase | The host can read unlocked keys and plaintext. Losing the phrase can permanently remove access.                                                                                                                |

## Public information

Diana exposes database IDs, versions, timestamps, recipient labels and public keys, collection and record IDs, mutation sizes, and encrypted index tags and list sizes. Use opaque IDs for sensitive applications. Repeated tags link index updates in the same scope and epoch. Posting IDs use a fresh pad nonce per rewrite. Query terms and network access patterns for individual records stay local because the browser downloads encrypted updates and searches in memory. Sharing a proof discloses its tokens and the posting membership they reveal. Frequency and auxiliary information can still expose search structure.

Permanent public ciphertext makes the project appropriate for demonstration and small, testnet workloads. Delete removes the current record, while chain history retains the encrypted payload. Large or high-update-volume databases incur RPC, replay, and gas costs.
