# Audit & test status — Rayls RWA Protocol

**Scope:** This file is a **public summary** only. Detailed security review notes, historical vulnerability analyses, and operational procedures are **not** published in this repository.

**Status:** Hackathon / reference prototype — **not** production-ready. A **formal third-party smart contract audit** is required before any mainnet or institutional use.

## Internal review & engineering

The codebase has been iterated with **internal design and security review** during development. Regression tests cover the current Solidity implementation. Nothing in this repository replaces an independent audit or legal/compliance sign-off.

## Automated tests (Solidity)

From the repository root:

```bash
npm ci
npm test
```

**Expected:** **70** passing Hardhat tests (see [`VERIFICATION.md`](./VERIFICATION.md) for the full local verification matrix).

## Security controls implemented (summary)

| Area | Examples |
|------|----------|
| Solidity | OpenZeppelin patterns, `AccessControl`, `ReentrancyGuard`, pausable circuit breakers, commitment bindings, custom errors |
| Bridge / marketplace | Parameter binding via `paramsHash`, replay protection, listing escrow patterns (see contracts) |
| API | Environment-based configuration, Pydantic validation |

For reporting issues and handling secrets, see [`SECURITY.md`](./SECURITY.md).

## Deployment state

Same narrative as **README § Deployed Contracts**: Rayls testnet lists **public v1** bytecode at the published addresses; **Solidity in this repo** may be ahead of that deployment. Use `npm run deploy:rayls` when you need on-chain bytecode aligned with the current `contracts/` tree.

## Before production

| Requirement | Notes |
|-------------|--------|
| External smart contract audit | Required |
| Key management & custody | Out of scope for this demo |
| Regulatory compliance | Separate from this codebase |

---

*Last updated: 2026 — public summary only.*
