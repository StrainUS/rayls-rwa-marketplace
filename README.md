# Rayls RWA Marketplace — Privacy-Preserving Tokenization

[![CI](https://github.com/StrainUS/rayls-rwa-marketplace/actions/workflows/ci.yml/badge.svg)](https://github.com/StrainUS/rayls-rwa-marketplace/actions/workflows/ci.yml)
[![Node.js 20+](https://img.shields.io/badge/Node.js-20%2B-3c873a?logo=node.js&logoColor=white)](https://nodejs.org)
[![License: Proprietary](https://img.shields.io/badge/license-Proprietary-b30000)](LICENSE)

**A reference implementation of confidential Real-World-Asset (RWA) tokenization** on a
privacy node, bridged to a public L1 marketplace, with AI-assisted compliance and
hash-commitment attestations.

> **Scope — read this first.** This repository is a **reference implementation / prototype**
> (EthCC Cannes 2026 lineage). It is **not** production-ready and **not** audited by a third
> party. A formal smart-contract audit and legal/compliance sign-off are required before any
> mainnet or institutional use. See [`docs/AUDIT_STATUS.md`](docs/AUDIT_STATUS.md).

---

## Verification at a glance

```bash
npm ci
npm run compile
npm test
```

Run these locally to reproduce the build and the contract test suite. Confirm the actual
outcome from your own run — this README does not hard-code a passing-test count.

---

## What this is

An end-to-end pattern for tokenizing real-world assets **without exposing private asset data
on a public chain**:

1. **Privacy node** — the asset lives confidentially; only a hash of its (encrypted) metadata
   is recorded on-chain. An auditor posts a *binding commitment* tying the asset to a specific
   set of bridge parameters.
2. **Bridge** — re-computes the commitment and refuses to mint unless the asset **and** its
   exact parameters match, preventing cross-asset replay and notional inflation.
3. **L1 marketplace** — issues ERC-1155 receipt tokens for fractional trading, with escrowed
   listings and a full pause circuit-breaker.

Full design: [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md).

## The contracts (the proof)

| Contract | What it does | Security design worth noting |
|---|---|---|
| [`L1RWAMarketplace.sol`](contracts/L1RWAMarketplace.sol) | ERC-1155 fractional RWA marketplace | Escrow-on-listing (no `setApprovalForAll`, no phantom liquidity), strict **CEI** in `buyListing`, `ReentrancyGuard`, `Pausable` as a *true* circuit breaker via `_update`, exact-payment (no refund push = no buyer DoS), protocol fee hard-capped at 5%, pull-payment for fees. |
| [`PrivacyNodeRWA.sol`](contracts/PrivacyNodeRWA.sol) | Confidential asset registry + auditor commitments | Commitments bound to **both** `assetId` and `paramsHash` → cross-asset replay and notional-inflation resistant; role-based (`ISSUER` / `AUDITOR` / `BRIDGE`). |
| [`RWABridge.sol`](contracts/RWABridge.sol) | Privacy-node → L1 bridge | Enforces both bindings before any receipt token can be minted. |

## AI-assisted compliance — the concept

Before an asset is certified, an **Adversarial Proof-of-Reasoning** step runs *two AI agents
with opposing mandates* (one arguing to approve, one to reject) and only certifies when the
adversarial review clears. The **design** is documented here; the concrete engine and prompts
are part of the private core (see *What's intentionally not here*).

## Zero-knowledge posture — honestly labelled

The confidentiality layer uses a **hash-commitment scheme** (hiding + binding), *not* a
Groth16/Circom circuit. This is stated plainly — see [`docs/ZK_PROOF.md`](docs/ZK_PROOF.md).
No cryptographic claim here is larger than what the code actually does.

## Tests

Solidity behaviour is covered by a Hardhat test suite (marketplace, privacy node, bridge,
and an audit PoC).

```bash
npm ci
npm run compile
npm test
```

## What's intentionally not here (vitrine / engine separation)

This is a **public showcase** of the on-chain protocol and its design. Deliberately kept in
the private core: the AI engine implementation and prompts, deployment scripts and
infrastructure, the frontend application, and all operational configuration. Showing the
contracts proves the engineering; withholding the engine protects the reusable IP. Nothing
here contains keys or secrets.

## License

Proprietary — © 2026 StrainUS. All rights reserved. See [`LICENSE`](LICENSE) and
[`NOTICE.md`](NOTICE.md). Reading the public source for evaluation is permitted; reuse,
forking, copying, or redistribution is not.

---

**Author:** StrainUS · [github.com/StrainUS](https://github.com/StrainUS)
