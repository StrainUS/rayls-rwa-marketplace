# Security Policy — Rayls RWA Protocol

**Status:** Testnet / demonstration — **not** production-ready  
**Last updated:** 2026

## Reporting vulnerabilities & handling secrets

- **Vulnerabilities:** report via [GitHub Security Advisories](https://docs.github.com/en/code-security/security-advisories/about-github-security-advisories) for this repository. **Do not** post exploit write-ups, live keys, or production data in public issues.
- **Credentials:** never commit private keys, seed phrases, or API keys. Use environment variables and keep `.env` out of git (see `.gitignore`). Public testnet RPC URLs and published contract addresses are **not** authentication secrets.

See the *"What's intentionally not here"* section of the [README](../README.md) for what belongs in this public repo versus the private core.

---

## Security measures (current codebase)

High-level controls in the Solidity layer include:

| Measure | Role |
|---------|------|
| OpenZeppelin v5 | Audited library building blocks |
| `ReentrancyGuard` | Reentrancy protection on sensitive flows |
| `AccessControl` | Role-separated operations (issuer, auditor, bridge, pauser, etc.) |
| `Pausable` | Emergency pause where applicable |
| Commitment & parameter binding | Bridge and privacy node coordinate via hashed commitments (see `contracts/`) |
| Custom errors | Clear, gas-efficient reverts |

This is a **non-exhaustive** summary for integrators. It is **not** a certificate of security.

---

## Dependency auditing

Dependencies are audited in CI on every push and pull request:

- **Production dependencies are audited as a blocking check** — `npm audit --omit=dev --audit-level=high` must pass. There are currently **no HIGH vulnerabilities in the production dependencies** (the only runtime dependency is OpenZeppelin Contracts).
- The **full dependency tree is also audited as an informational, non-blocking check** — `npm audit --audit-level=high`. Its output is shown in full and is never suppressed.
- The HIGH advisories currently reported by the full audit are all in **transitive development dependencies of the Hardhat toolchain** (e.g. `ws`, `undici`, `lodash`, `serialize-javascript`, `tmp`). These are build/test tooling and are **not shipped or deployed with the contracts**.
- Clearing them at the source requires a **major Hardhat/toolbox upgrade**. That migration is intentionally deferred to a **separate lot**, with non-regression tests, rather than forced here.

---

## Known limitations (demonstration scope)

| Topic | Note |
|-------|------|
| Formal audit | **Not** replaced by internal review or tests |
| ZK narrative | Binding commitments / hashes as in code — not a full zk-SNARK circuit product |
| AI layer | Demonstration prompts — not a licensed compliance product |
| Testnet | No mainnet guarantees |

---

## Threat model (abbreviated)

**Assets:** on-chain receipt tokens and contract state; off-chain metadata and keys must stay out of the repo.  
**Assumptions:** deployer keys and API keys are stored only in secure environment configuration.

Detailed threat analyses and operational security procedures are **not** published in this public repository.

---

## Coordinated disclosure

1. Do **not** open a public issue with exploit details.  
2. Open a **private** advisory for this repo.  
3. Allow time for assessment and patch before public discussion.

Suggested expectations: initial acknowledgment within a few business days; severity-dependent timelines for fixes.

---

## Legal disclaimer

This software is provided **as-is** for demonstration and hackathon purposes. It is **not** warranted for production, regulated, or mainnet use without professional review and appropriate legal framework.

**Testnet only** unless you have completed independent audit and compliance review.
