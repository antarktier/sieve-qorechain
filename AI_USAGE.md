# AI usage

Sieve was developed with Codex CLI using GPT-6.2-Sol. Codex wrote and integrated the Solidity registry, TypeScript cryptography and SDK, React terminal, Diana publishing and snapshot scripts, tests, and documentation.

The human developer defined the hackathon scope, chose the static-first architecture and shared visual system, reviewed the implementation and its design decisions, and directed release verification. The terminal keeps encryption, search, and proof checking in the client. Public Diana events carry ciphertext and authenticated updates. The registry commits every version and enforces writer authorization.

Verification includes 15 Forge tests, 18 Vite+ tests, and three Playwright tests. The browser suite checks eight screens at 1,440 and 390 pixels in both themes. The published databases view is also tested at 913 pixels. Axe found zero serious or critical violations across 38 screen checks. Regression tests check Diana timestamps in the SDK, checkpoint replay, Databases, and History. A six-version Diana run verified publication, an authorized collaborator's edit and deletion, and revocation for subsequent epochs. A production browser build verified the live proof without a key.

Sieve targets small Diana testnet workloads. Public chain history retains ciphertext and visible metadata, and larger databases increase replay cost. The terminal is hosted at sieve.antarktier.com. The assets-only Worker uses Diana as its data source.
