# Architecture — Rayls RWA Protocol

**Version:** 2.1.0 — EthCC Cannes 2026 (reference implementation)
**Author:** StrainUS · github.com/StrainUS
**Last Updated:** April 2026

---

## System Overview

Rayls RWA Protocol enables privacy-preserving tokenization of real-world assets with AI-powered
compliance, Zero-Knowledge proofs, and three institutional-grade risk mechanisms:
Adversarial Proof-of-Reasoning (APoR), Living Compliance Shield, and Systemic Contagion Monitor.

---

## High-Level Architecture

```
┌─────────────────────────────────────────────────────────────────────────────────┐
│                         RAYLS RWA PROTOCOL — SYSTEM MAP                         │
└─────────────────────────────────────────────────────────────────────────────────┘

 PRIVACY NODE (Rayls L2)          AI AGENTS LAYER              L1 PUBLIC CHAIN
 ┌──────────────────────┐    ┌──────────────────────┐    ┌──────────────────────┐
 │  AES-256-GCM         │    │  Attestation Agent   │    │  ERC-1155 Tokens     │
 │  Encrypted Metadata  │───▶│  ZK Commitment       │───▶│  Fractional Trading  │
 │  ACL Access Rules    │    │  ECDSA Signed        │    │  AI Provenance       │
 │  Pedersen Commitment │    ├──────────────────────┤    │  On-Chain Settlement │
 └──────────┬───────────┘    │  Compliance Agent    │    └──────────┬───────────┘
            │                │  KYC · AML · MiCA    │               │
            │                │  Claude Sonnet 4.6   │               │
            │                ├──────────────────────┤               │
            │                │  APoR Dual-Agent     │               │
            │                │  Champion vs Officer │               │
            │                ├──────────────────────┤               │
            │                │  Contagion Monitor   │               │
            │                │  Basel III Matrix    │               │
            │                └──────────────────────┘               │
            │                                                        │
            └──────────────── RWABridge.sol (Cross-Chain) ──────────┘
                              ZK Proof Verification · Atomic Mint
```

---

## Deployed Contracts — Rayls Testnet (Chain ID: 7295799)

These three contracts are **live on testnet** (public bytecode on the [explorer](https://testnet-explorer.rayls.com)). The backend defaults to these addresses when env vars are empty (see `backend/agents/blockchain.py`).

> ⚠️ Bytecode at those addresses is the **v1 pre-audit** deployment. The Solidity in this repo includes **v2/v3** fixes that may **not** match v1 on-chain. For full parity with `contracts/*.sol`, run `npm run deploy:rayls` — [`scripts/deploy.js`](./scripts/deploy.js) upserts `.env` and `backend/.env`.

| Contract | v1 address (live on testnet) | Match current repo source? |
|---|---|---|
| PrivacyNodeRWA | [`0x8A7747B5F461cfD18a494E795aEC8e341f4aba51`](https://testnet-explorer.rayls.com/address/0x8A7747B5F461cfD18a494E795aEC8e341f4aba51) | Redeploy for v2/v3 ABI |
| L1RWAMarketplace | [`0x292Af5AC8CaC9F6E3842602D1a192f8C03953edf`](https://testnet-explorer.rayls.com/address/0x292Af5AC8CaC9F6E3842602D1a192f8C03953edf) | Redeploy for v2/v3 ABI |
| RWABridge | [`0xaB11311dDACd6649e2827831d18EdA0d504a9A39`](https://testnet-explorer.rayls.com/address/0xaB11311dDACd6649e2827831d18EdA0d504a9A39) | Redeploy for v2/v3 ABI |

- **Deployer:** `0x2F34010BBBB3B070F25491fF403e0E22dc0485e3`
- **Explorer:** https://testnet-explorer.rayls.com
- **RPC:** https://testnet-rpc.rayls.com
- **Gas Token:** USDr

---

## Smart Contract Architecture

```
Rayls RWA Protocol
│
├── Privacy Layer (Rayls L2)
│   └── PrivacyNodeRWA.sol
│       ├── Inherits: AccessControl, ReentrancyGuard
│       ├── Roles: ISSUER_ROLE · AUDITOR_ROLE · BRIDGE_ROLE
│       └── Functions:
│           - createAsset(bytes32 metadataHash, uint8 kycLevel)
│           - postCommitment(bytes32 commitment, uint256 assetId, bytes32 paramsHash)
│           - markBridged(uint256 assetId)
│           - verifyCommitment(bytes32 commitment, uint256 assetId, bytes32 paramsHash)
│           - assetExists(uint256 assetId)
│
├── Bridge Layer (Cross-Chain)
│   └── RWABridge.sol
│       ├── Inherits: AccessControl, ReentrancyGuard, Pausable
│       ├── Roles: RELAYER_ROLE · PAUSER_ROLE
│       └── Functions:
│           - bridgeAsset(uint256 assetId, bytes32 commitment,
│                         string assetType, uint256 notional,
│                         uint256 fractions, bytes32 complianceHash,
│                         address recipient)
│           - computeParamsHash(...) → bytes32
│           - pause() / unpause()
│
└── Marketplace Layer (Rayls L1)
    └── L1RWAMarketplace.sol
        ├── Inherits: ERC1155, AccessControl, ReentrancyGuard, Pausable
        ├── Roles: MINTER_ROLE · PAUSER_ROLE
        └── Functions:
            - mintReceiptToken(...)
            - createListing(uint256 tokenId, uint256 amount, uint256 pricePerUnit)
            - buyListing(uint256 listingId, uint256 amount)  ← payable
            - cancelListing(uint256 listingId)               ← works while paused
            - setProtocolFee(uint256 bps)                    ← ≤ 500 bps (v2)
            - withdrawFees(address to)
            - pause() / unpause()
```

---

## Access Control Matrix

| Role | Contract | Permission |
|---|---|---|
| DEFAULT_ADMIN_ROLE | All | Grant / revoke roles, `setProtocolFee`, `withdrawFees` |
| ISSUER_ROLE | PrivacyNodeRWA | `createAsset` |
| AUDITOR_ROLE | PrivacyNodeRWA | `postCommitment` |
| BRIDGE_ROLE | PrivacyNodeRWA | `markBridged` |
| RELAYER_ROLE | RWABridge | `bridgeAsset` |
| PAUSER_ROLE | RWABridge, L1RWAMarketplace | `pause` / `unpause` |
| MINTER_ROLE | L1RWAMarketplace | `mintReceiptToken` (granted to `RWABridge`) |

---

## 5-Step Tokenization Pipeline

```
  ┌─────────────────────────────────────────────────────────────────────┐
  │                   TOKENIZATION WORKFLOW                              │
  └─────────────────────────────────────────────────────────────────────┘

  01 ── PRIVACY NODE
        Asset created on L2 with AES-256-GCM encrypted metadata (off-chain)
        Contract: PrivacyNodeRWA.createAsset(metadataHash, kycLevel)
        Emits AssetCreated(assetId, issuer, kycLevel)

          │
          ▼

  02 ── AI ATTESTATION
        Claude Sonnet generates an asset identifier + value range
        On-chain we expose only metadataHash + kycLevel — never the raw notional
        Range example on-chain: "200k–1M EUR" — never "1,000,000 EUR"

          │
          ▼

  03 ── AI COMPLIANCE  ──────────────────────────────────────┐
        Standard:   Claude Sonnet KYC/AML/sanctions/PEP      │ ADVERSARIAL MODE (APoR)
        Adversarial: Deal Champion vs Risk Officer            │ Two instances — asyncio.gather()
        Arbiter synthesizes final verdict                     │ reasoning_hash posted on-chain
        Living Compliance TTL applied per asset type          └──────────────────────────────

          │
          ▼

  04 ── BRIDGE (Atomic)
        A) AUDITOR_ROLE calls PrivacyNodeRWA.postCommitment(
             commitment, assetId, paramsHash
           )   ← binds commitment to {assetId, bridge params}
        B) RELAYER_ROLE calls RWABridge.bridgeAsset(
             assetId, commitment, assetType, notional,
             fractions, complianceHash, recipient
           )
           - verifies commitments[c].assetId == assetId
           - recomputes paramsHash on-chain → must match
           - marks processed, calls markBridged, mints receipt to `recipient`
        All-or-nothing: reverts if any check fails

          │
          ▼

  05 ── L1 MARKETPLACE
        ERC-1155 receipt token tradeable as fractional shares
        Seller calls setApprovalForAll(marketplace, true) then createListing(...)
        Buyer calls buyListing(listingId, amount){ value: price * amount }
        Protocol fee (≤ 5%, capped) routed to feeRecipient
        Pausable + ReentrancyGuard on all state-changing calls
```

---

## The 3 Unique Mechanisms

### Mechanism 1 — Adversarial Proof-of-Reasoning (APoR)

```
 ┌──────────────────┐         ┌──────────────────┐
 │  DEAL CHAMPION   │         │   RISK OFFICER   │
 │                  │   ⚔️    │                  │
 │  Mandate: APPROVE│◀───────▶│  Mandate: REJECT │
 │  asyncio task 1  │         │  asyncio task 2  │
 └────────┬─────────┘         └────────┬─────────┘
          │                            │
          └──────────┬─────────────────┘
                     ▼
            ┌─────────────────┐
            │    ARBITER      │
            │  Synthesizes    │
            │  Final Verdict  │
            └────────┬────────┘
                     │
                     ▼
         reasoning_hash = SHA-256(champion + risk + arbiter)
                  └── Posted on-chain → Immutable audit trail
```

**Outputs:** `risk_score` · `dissent_score` · `dissent_level` · `requires_human_review` · `reasoning_hash`  
**Satisfies:** Basel III Article 239 (dual-control) · DORA (AI explainability)

---

### Mechanism 2 — Living Compliance Shield

```
 ┌────────────────┬─────────┬────────────────┐
 │  Asset Type    │   TTL   │  Re-attest     │
 ├────────────────┼─────────┼────────────────┤
 │ CORPORATE BOND │  30 d   │  Monthly       │
 │ EQUITY         │   7 d   │  Weekly        │
 │ REAL ESTATE    │  90 d   │  Quarterly     │
 │ COMMODITY      │  14 d   │  Bi-monthly    │
 └────────────────┴─────────┴────────────────┘

  ACTIVE ──── (J-7) ───▶ EXPIRING_SOON ────▶ EXPIRED
                                                 │
                                    tradingEnabled = false
                                    Smart contract freezes trading
```

**Satisfies:** MiCA Article 45 (continuous compliance monitoring)

---

### Mechanism 3 — Systemic Contagion Monitor

```
  New Asset Transaction
        │
        ▼
  ┌─────────────────────────────────────────────────────┐
  │  Correlation Matrix Scan (all 10 registry assets)   │
  │                                                      │
  │  Same sector     → +0.50 correlation                 │
  │  Same jurisdiction → +0.20 correlation               │
  │  Same type       → +0.20 correlation                 │
  │  Similar rating  → +0.10 correlation                 │
  └─────────────────────────────┬───────────────────────┘
                                │
                                ▼
  ┌─────────────────────────────────────────────────────┐
  │  Basel III Concentration Check                       │
  │                                                      │
  │  sector_exposure_after / BUYER_AUM × 100 = pct      │
  │  if pct > 25.0% → BLOCKED (Basel III breach)        │
  └─────────────────────────────┬───────────────────────┘
                                │
                                ▼
  contagion_score = max_corr × 0.4 + concentration × 0.4 + density × 0.2

  ┌────────────┬────────────┬────────────┬────────────┐
  │   < 0.25   │   < 0.50   │   < 0.75   │   ≥ 0.75   │
  │    SAFE    │  ELEVATED  │    HIGH    │  SYSTEMIC  │
  │     ✓      │    ⚠️      │    ⚠️      │  BLOCKED   │
  └────────────┴────────────┴────────────┴────────────┘
```

**Satisfies:** Basel III 25% AUM concentration limit · DORA systemic risk monitoring

---

## API Endpoints

| Endpoint | Method | Description |
|---|---|---|
| `/api/` | GET | API info · contract addresses |
| `/api/health` | GET | Live RPC ping · AI status · block number |
| `/api/attest` | POST | ZK attestation — Pedersen commitment |
| `/api/compliance` | POST | Standard AI compliance report |
| `/api/compliance/adversarial` | POST | APoR dual-agent debate |
| `/api/contagion` | POST | Systemic contagion analysis |
| `/api/registry` | GET | Live asset registry with compliance TTL |

---

## On-Chain Data Structures

```solidity
// PrivacyNodeRWA.sol (v2 — struct packed into 2 slots)
struct Asset {
    bytes32 metadataHash;   // slot 0  — AES-256-GCM encrypted data hash
    address issuer;         // slot 1 (20 bytes)
    uint8   kycLevel;       // slot 1 — 0 none · 1 basic · 2 standard · 3 enhanced
    bool    bridged;        // slot 1
}

// Binds a commitment to a specific asset AND to bridge parameters (v2)
struct Commitment {
    uint256 assetId;
    bytes32 paramsHash;     // keccak256(assetId, assetType, notional, fractions, complianceHash)
}

mapping(bytes32 => Commitment) public commitments;

// L1RWAMarketplace.sol
struct ReceiptToken {
    uint256 tokenId;
    string  assetType;
    uint256 notional;          // in cents (no floating point)
    uint256 totalFractions;
    bytes32 zkHash;            // the commitment from the bridge
    bytes32 complianceHash;    // AI compliance report hash
    bool    tradingEnabled;
    bool    aiCertified;
}

struct Listing {
    uint256 tokenId;
    address seller;
    uint256 amount;
    uint256 pricePerUnit;
    bool    active;
}
```

---

## ZK Value Ranges (Privacy-Preserving)

| Range Label | Min (EUR) | Max (EUR) |
|---|---|---|
| `< 50k` | 0 | 50,000 |
| `50k – 200k` | 50,000 | 200,000 |
| `200k – 1M` | 200,000 | 1,000,000 |
| `1M – 10M` | 1,000,000 | 10,000,000 |
| `10M – 100M` | 10,000,000 | 100,000,000 |
| `100M – 500M` | 100,000,000 | 500,000,000 |
| `500M – 1B` | 500,000,000 | 1,000,000,000 |
| `1B – 10B` | 1,000,000,000 | 10,000,000,000 |
| `> 10B` | 10,000,000,000 | ∞ |

---

## Tech Stack

| Layer | Technology | Version |
|---|---|---|
| Smart Contracts | Solidity | ^0.8.24 |
| Contract Libraries | OpenZeppelin | v5.6.1 |
| Token Standard | ERC-1155 | — |
| Deployment | Foundry (Forge) | latest |
| Backend | FastAPI · Python | async / 3.14 |
| AI Agents | Claude Sonnet 4.6 | claude-sonnet-4-20250514 |
| Concurrency | asyncio.gather | Parallel dual-agent |
| Frontend | React | 19 |
| ZK Commitment | Pedersen-style SHA-256 | — |
| Metadata Encryption | AES-256-GCM | Off-chain |
| Signatures | ECDSA (eth_account) | secp256k1 |
| Blockchain | Rayls Testnet | Chain ID 7295799 |

---

## Regulatory Coverage

| Regulation | Mechanism | Status |
|---|---|---|
| Basel III Art. 239 — dual control | Adversarial Proof-of-Reasoning | Implemented |
| Basel III 25% AUM concentration | Contagion Monitor | Implemented |
| MiCA Article 45 — continuous monitoring | Living Compliance Shield | Implemented |
| DORA — AI explainability | reasoning_hash on-chain | Implemented |
| FATF — AML screening | Compliance Agent | Implemented |
| OFAC / EU / UN sanctions | Every compliance report | Implemented |

---
# Repository Structure

```
rayls-rwa-marketplace/
│
├── contracts/
│   ├── PrivacyNodeRWA.sol          # L2 confidential privacy layer (257 LOC)
│   ├── L1RWAMarketplace.sol        # Public ERC-1155 marketplace (251 LOC)
│   └── RWABridge.sol               # Cross-chain atomic bridge (150 LOC)
│
├── backend/
│   └── agents/
│       └── server.py               # FastAPI · all AI agents · all endpoints
│
├── frontend/
│   └── src/
│       ├── App.js                  # Router
│       └── RaylsApp.js             # Full UI — Workflow · Shield · Contracts · Agent
│
├── metadata/
│   ├── 101.json                    # ERC-1155 token metadata
│   └── images/token.svg            # Token artwork
│
├── scripts/
│   └── deploy.js                   # Deployment script (Hardhat)
│
├── test/                           # Hardhat test suite
│
├── docs/                           # Additional guides
│
├── ARCHITECTURE.md                 # This file
├── PITCH.md                        # Pitch script + demo guide
├── README.md                       # Project overview + badges
├── SECURITY.md                     # Security policy & disclosure
├── VERIFICATION_REPORT.md          # Contract verification + test results
├── start-cannes.sh                 # One-click launcher
└── hardhat.config.js               # Rayls network configuration
```

---

Copyright 2026 StrainUS — All Rights Reserved
