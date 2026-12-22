# Kendali

**Your Money. Your Rules. Your AI.** Policy-controlled treasury execution for AI agents on Stellar.

**Live demo (Stellar testnet):** <https://kendali-production.up.railway.app> — open the site and choose **Try demo wallet** to sign in with a browser-generated testnet wallet, no extension needed.

Kendali lets a treasury owner define spending rules that are enforced on-chain by Soroban contracts, then let AI and autonomous agents propose or execute payments only inside those rules. Every executed payment produces a verifiable on-chain receipt.

---

## Table of Contents

1. [Project Overview](#1-project-overview)
2. [The Problem](#2-the-problem)
3. [Our Solution](#3-our-solution)
4. [Key Features](#4-key-features)
5. [Product Screenshots](#5-product-screenshots)
6. [How It Works](#6-how-it-works)
7. [System Architecture](#7-system-architecture)
8. [Technology Stack](#8-technology-stack)
9. [Supported Assets & Networks](#9-supported-assets--networks)
10. [Security Architecture](#10-security-architecture)
11. [Compliance & Regulatory Considerations](#11-compliance--regulatory-considerations)
12. [Project Structure](#12-project-structure)
13. [Getting Started](#13-getting-started)
14. [Environment Variables](#14-environment-variables)
15. [Development Workflow](#15-development-workflow)
16. [Testing](#16-testing)
17. [Roadmap](#17-roadmap)
18. [Limitations & Known Issues](#18-limitations--known-issues)
19. [Contributing](#19-contributing)
20. [License](#20-license)

---

## 1. Project Overview

Kendali is a non-custodial treasury control plane for AI agents on Stellar. An owner deploys a Soroban treasury contract, writes spending rules that the contract itself enforces, and then optionally hands scoped mandates to AI-driven assistants and autonomous agents. Agents can only move funds inside those rules; anything else is rejected by the contract on-chain, not just by the app.

Kendali is a working application, not a prototype:

- **Deployed and live on Stellar testnet** at <https://kendali-production.up.railway.app>.
- **Two Soroban contracts** (a treasury and a factory) written in Rust with `soroban-sdk` 30, compiled to `wasm32v1-none`.
- **A full Next.js 15 application** with 46 API route handlers, 8 authenticated pages plus a public receipt page, 13 server-side domain services, and Prisma/SQLite persistence.
- **263 passing Vitest tests** across 20 test files, plus **29 passing Rust contract tests** (23 treasury, 6 factory).
- **Real testnet transactions** for every flow — treasury creation, deposits, policy updates, agent registration and activation, owner payments, agent payments, AI-assisted payments, allocations, and TTL renewal. See [Verified testnet activity](#verified-testnet-activity).

**Verifiable on-chain:** every flow described here has a real Stellar testnet transaction — see [Verified testnet activity](#verified-testnet-activity). A public receipt link (`/r/<token>`) is created from any receipt's detail page after signing in and can be revoked at any time.

Kendali is **testnet-only today**. No mainnet deployment, no real funds, and no third-party audit. See [Compliance & Regulatory Considerations](#11-compliance--regulatory-considerations) and [Limitations & Known Issues](#18-limitations--known-issues).

---

## 2. The Problem

AI agents are already good at deciding *what* to pay for. They are still bad at being trusted with a wallet.

**1. Giving an agent a private key is all-or-nothing.** The moment an agent holds a signing key, its blast radius is the entire balance. Prompt injection, a bad tool call, a hallucinated recipient, or a compromised dependency all become an unconditional transfer. There is no "spend up to this much, only to these people, only during business hours" primitive in the wallet itself.

**2. Prompt-level guardrails are not enforcement.** Telling a model "never spend more than 50 XLM" is a suggestion. It lives in the same context window that an attacker can influence. A guardrail that can be argued with is not a control.

**3. Off-chain allowlists are a single point of failure.** If the spending limit lives only in an application database, a bug, a leaked session, or a compromised server bypasses it entirely. The chain settles whatever it is told to settle.

**4. Invoice data is untrusted input.** Handing a raw invoice to an AI and letting it construct a payment is a classic injection surface. The document can contain instructions, a wrong address, a wrong amount, or a homoglyph. Extraction has to be treated as transcription, never as authority.

**5. Agent payments are hard to audit.** When an autonomous system spends money, the operator needs a record that is not just a row in the agent's own database: who authorised it, under which policy version, in which transaction, at which ledger.

**6. Soroban contract state expires.** A Soroban contract instance has a time-to-live. A treasury that nobody touches can be archived by the network, which is a silent failure mode for a "set and forget" treasury.

---

## 3. Our Solution

Kendali moves the spending policy *into the contract* and gives the agent a *mandate*, not a key.

- **The policy is on-chain state, not app config.** Per-transaction limit, daily limit, owner-approval threshold, allowed hours (UTC), and a recipient allowlist are stored in the treasury contract. `pay()` re-checks every one of them on-chain. If the app is buggy or malicious, the contract still refuses.
- **Agents get a mandate and their own key.** Each agent has its own Stellar account, its own per-transaction and daily limits, and a `can_execute` flag, all stored on-chain. The agent signs its own transactions. Kendali never holds a private key.
- **The owner's wallet is the only root of authority.** Creating a treasury, changing a policy, setting an agent, pausing, withdrawing, and executing an allocation all require a transaction signed by the owner. Policy updates are versioned in the database with the transaction hash that applied them.
- **AI extracts; humans authorise.** The AI assistant turns an invoice into a *structured proposal* with a visible model name and per-field confidence. It cannot sign, cannot submit, cannot change a policy, and cannot create a proposal that skips approval. Every AI proposal starts as `PENDING_APPROVAL` and still passes the same server-side policy evaluation and the same on-chain checks.
- **Every state-changing call is a prepared action.** Chain writes follow `PREPARED → SUBMITTING → SUBMITTED → CONFIRMED | FAILED | EXPIRED`, with the transaction hash and signer verified on submit, stuck actions reconciled, and side effects applied exactly once.
- **Receipts are verifiable, not decorative.** Confirming a payment creates a receipt bound to the transaction hash, ledger, sender, recipient, amount, and memo. Anyone can re-verify it against Soroban RPC (with a Horizon fallback) or view it through a revocable public link.
- **Expiry is visible and fixable.** The treasury page shows remaining contract instance lifetime and lets anyone call the permissionless keeper entrypoints (`extend_instance_ttl`, `renew_executed_refs`) or restore archived state.

The result: an agent can be given real spending power with a blast radius that is defined in code, checked by a contract, and auditable after the fact.

---

## 4. Key Features

### Treasury

Deploy a per-owner Soroban treasury through the factory, deposit, withdraw, pause/resume, and view live on-chain balance. The page also shows contract state lifetime and offers the permissionless TTL keeper plus state restoration for archived contracts.

### Spending Policies

Per-transaction limit, daily limit, owner-approval threshold, active hours, and recipient allowlist stored in the treasury contract with version history. Every policy change is signed by the owner's wallet and applied on-chain. Allowed hours are evaluated in UTC and support overnight windows (start later than end).

### AI Payment Assistant

Upload an invoice (PNG, JPEG, WebP, or PDF up to 10 MB) or paste its text for structured extraction through OpenRouter's free models (`openrouter/free` by default), review every field, and create a payment proposal. AI proposals always require owner approval and are never trusted as instructions. The model actually used is returned and displayed.

### Payment Executions

Owner, AI, and agent proposals with approve/reject, idempotent execution, agent mandate checks, explicit policy-violation errors, and receipts created on confirmation. Proposals expire 24 hours after creation.

### Revenue Allocation

Percentage rules stored on-chain, largest-remainder integer split so every stroop is accounted for, preview, and owner-triggered execution. Only the owner can trigger a split; agents cannot allocate.

### Receipts

On-chain verification via Soroban RPC (Horizon fallback), shareable public links at `/r/<token>` that can be revoked, and Stellar Explorer links. Each receipt records the transaction hash, ledger, sender, recipient, amount, asset, memo, and verification timestamp.

### Agent Integration

Register an agent with a Stellar address and mandate, receive an API key once, rotate or revoke the key, activate/pause/revoke the mandate, and let agents create proposals and self-execute payments within their mandate via a bearer-token API.

### Contract state lifetime

The treasury page shows how long the contract instance stays live on Soroban and lets the owner call the permissionless keeper (`extend_instance_ttl` / `renew_executed_refs`) or restore archived state, so an idle treasury is not silently archived.

---

## 5. Product Screenshots

All screenshots below were captured from the deployed application at <https://kendali-production.up.railway.app> against Stellar testnet. They show real testnet state — the same treasury, payments, and transactions listed under [Verified testnet activity](#verified-testnet-activity).

### Landing page

![Kendali landing page](docs/screenshots/01-landing.jpg)

### Treasury

![Treasury overview with live on-chain balance](docs/screenshots/02-treasury.jpg)

### Spending Policies

![On-chain spending policy and update form](docs/screenshots/03-policies.jpg)

### AI Payment Assistant

![AI invoice extraction form](docs/screenshots/04-assistant.jpg)

### Payment Executions

![Payment proposal form with policy check](docs/screenshots/05-payments.jpg)

### Revenue Allocation

![On-chain allocation rules and execution](docs/screenshots/06-allocation.jpg)

### Receipts

![Receipt list with verification state](docs/screenshots/07-receipts.jpg)

### Agent Integration

![Agent registration and on-chain mandate](docs/screenshots/08-agents.jpg)

### Receipt detail (authenticated)

![Receipt detail with on-chain verification panel](docs/screenshots/09-receipt-detail.jpg)

### Public receipt (read-only, no login)

![Public receipt page](docs/screenshots/10-public-receipt.jpg)

---

## 6. How It Works

### 6.1 Sign in

Kendali uses a SEP-10-style challenge. The server creates a challenge transaction containing a `ManageData` nonce and returns its XDR. The wallet signs it; the signature is verified server-side; **the challenge is never submitted to the network**. On success the server issues an HS256 JWT in an httpOnly `kendali_session` cookie.

No wallet extension? **Try demo wallet** generates a testnet burner keypair in the browser, funds it through Friendbot via a rate-limited server route, and signs the same real testnet transactions. The secret stays in the browser's `localStorage`, and the feature is hidden outside testnet.

### 6.2 Create a treasury

The owner signs a `create_treasury` call on the factory contract. The factory deploys one treasury per owner and asset and records the mapping. The treasury is immediately usable for deposits and policy configuration.

### 6.3 Write the rules

Policy changes are prepared server-side, signed by the owner's wallet, and applied through `configure_policy`. Each applied change increments the on-chain policy and is stored as a new `PolicyVersion` row with the transaction hash that applied it, so the history of what was enforced is auditable.

### 6.4 Propose a payment

A proposal can come from three places: the owner (manual form), the AI assistant (extracted from an invoice), or an agent (bearer-token API). All three create a `Payment` row and run the same server-side policy evaluation, which returns an explicit outcome. Nothing is submitted to the chain at this stage.

### 6.5 Approve

Payments at or above the owner-approval threshold start as `PENDING_APPROVAL` and need an explicit owner approval. Payments below the threshold can be approved automatically — but only inside an active policy, an active agent mandate, and the remaining daily allowance.

### 6.6 Execute

Execution prepares an unsigned transaction (`PREPARED`), returns its XDR and hash, and waits for the signer. The signer is the owner for owner flows, or the agent's own Stellar key for agent self-execution. On submit, Kendali verifies the transaction hash and signer, then polls until `CONFIRMED`, `FAILED`, or `EXPIRED`.

### 6.7 Confirm and receipt

When the transaction confirms, the side effects (payment status, treasury activity, receipt) are applied exactly once in a single database transaction. The receipt is bound to the transaction hash and can be re-verified later against Soroban RPC.

### 6.8 Share (optional)

The owner can publish a read-only link at `/r/<token>`. It exposes only public on-chain data: amount, asset, sender, recipient, memo, ledger, timestamps, network, and transaction hash. Internal IDs, agent names, and policy details are never exposed. The link can be revoked at any time.

---

## 7. System Architecture

### 7.1 Layers

| Layer | Location | Responsibility |
| --- | --- | --- |
| UI pages | `src/app/(app)/**` | Server components for the authenticated app shell |
| Public page | `src/app/r/[token]` | Read-only receipt view, no session |
| API routes | `src/app/api/**` | 46 route handlers: auth, treasury, policies, payments, allocations, receipts, agents, AI, public |
| Server services | `src/server/services/*` | 13 modules holding domain logic and persistence |
| Domain rules | `src/domain/*` | Pure, unit-tested logic: money, policy, payment state machine, allocation split, addresses, errors |
| Stellar layer | `src/server/stellar/*` | Transaction building, simulation, submission, reads, TTL, encoding, error mapping |
| AI boundary | `src/server/ai/*` | OpenRouter provider adapter, isolated from invoice validation |
| Persistence | `prisma/schema.prisma` | SQLite via Prisma 6 |
| Contracts | `contracts/*` | Soroban treasury and factory, the actual enforcement point |

### 7.2 Contracts

- **`contracts/kendali-treasury`** (804 LOC, `soroban-sdk` 30.1.0) — policy storage and enforcement, owner `pay`/`withdraw`, agent `pay`, deposits, pause, allocation rules and execution, replay protection, and the permissionless TTL keepers (`extend_instance_ttl`, `renew_executed_refs`).

  Public entrypoints: `deposit`, `withdraw`, `pay`, `configure_policy`, `set_agent`, `remove_agent`, `set_paused`, `set_allocation_rules`, `clear_allocation_rules`, `execute_allocation`, `extend_instance_ttl`, `renew_executed_refs`, plus read-only getters (`get_owner`, `get_token`, `get_policy`, `get_paused`, `get_spent_today`, `get_agent`, `get_agent_spent_today`, `get_allocation_rules`, `is_ref_executed`, `get_balance`).

  Enforced error codes include `Unauthorized`, `InvalidAmount`, `PolicyInactive`, `Paused`, `PerTxLimitExceeded`, `DailyLimitExceeded`, `RecipientNotAllowed`, `OutsideAllowedHours`, `ApprovalRequired`, `AgentInactive`, `AgentLimitExceeded`, `DuplicatePayment`, `InsufficientBalance`, and `InvalidPolicy`.

- **`contracts/kendali-factory`** (154 LOC) — stores the admin and treasury WASM hash; `create_treasury(...)` deploys one treasury per owner and `get_treasury_for_owner(...)` looks it up.

```bash
npm run contract:test    # cargo test
npm run contract:build   # wasm32v1-none release build
```

Current testnet factory: `CDFYUGXA5COZLPCNFVPEKVK7OZGHHSCZ7MPAZ7KXK4IUGB56H7LTTSCL` (admin `GAZKAS452N4PAGBCN75PAPWSGAPQAPBMZT5O2WQTZKR2UDAHNVHSHQJH`). It includes the TTL keeper entrypoints and `get_treasury_for_owner`.

The earlier deployment `CBFOZZIGPOCFOLZLRBSMCC4Q6AVEEIWJP6NPN7YIHVY66AXCOWYDYCVL` is kept for treasuries created before the upgrade; it lacks those entrypoints, so the app falls back to a read-only TTL extension for it. Run `npm run chain:setup` to deploy your own factory.

### 7.3 Prepared actions

Every state-changing chain call follows `PREPARED → SUBMITTING → SUBMITTED → CONFIRMED | FAILED | EXPIRED`.

- Submit verifies the transaction hash and signer.
- Stuck or expired actions are reconciled.
- Confirmed side effects are applied once, in a database transaction, and the effect result is persisted on the action so polling returns the same result as the submit response.
- Payments are idempotent per treasury + idempotency key.
- A unique `activeKey` claim (`payment:<id>`, `treasury:<owner>`, `allocation:<treasury>`) allows only one in-flight action per payment, per owner (treasury creation), and per treasury (allocation). SQLite allows many `NULL`s in a unique index, so the claim is released race-free by setting it to `NULL` at a terminal state.

### 7.4 Data model

`prisma/schema.prisma` defines 12 models and 3 migrations (`init`, `harden_actions_sessions_ratelimits`, `store_action_effect_result`):

`User` (address, `sessionEpoch`), `AuthChallenge` (nonce, expiry, consumption), `RateLimitBucket` (durable fixed-window counters), `Treasury`, `PolicyVersion`, `Payment`, `Activity`, `Receipt` (with `shareToken`), `Agent` (with `apiKeyHash`), `AllocationRuleSet`, `AllocationRun`, `PreparedAction` (with `activeKey`, `result`).

Private keys are never stored. Only wallet addresses, API key hashes, and transaction state live in the database.

### 7.5 Request flow for an agent payment

```text
Agent (Bearer kd_…)
  │
  ├─ POST /api/agent/payments        → Payment row + policy evaluation
  │                                    (APPROVED or PENDING_APPROVAL)
  ├─ POST /api/agent/payments/:id/execute
  │        → PreparedAction PREPARED, returns unsigned XDR + hash
  ├─ Agent signs XDR with its own Stellar key (never sent to Kendali)
  ├─ POST /api/agent/actions/:id/submit  → hash + signer verified, submitted
  └─ GET  /api/agent/actions/:id         → CONFIRMED | FAILED | EXPIRED
                                          → receipt created exactly once
```

---

## 8. Technology Stack

### Application

| Concern | Choice | Version |
| --- | --- | --- |
| Framework | Next.js (App Router) | 15.5.31 |
| UI runtime | React / React DOM | 19.1.1 |
| Language | TypeScript | 5.9.3 |
| Styling | Tailwind CSS | 3.4.19 |
| Font | Inter (variable, self-hosted via `@fontsource-variable/inter`) | 5.3.2 |
| Icons | `lucide-react` | 0.468.0 |
| Validation | Zod | 3.25.76 |
| Session tokens | `jose` (HS256 JWT) | 6.3.1 |
| Class helpers | `clsx` | 2.1.1 |

### Chain and data

| Concern | Choice | Version |
| --- | --- | --- |
| Stellar SDK | `@stellar/stellar-sdk` | 17.5.0 |
| Wallet connector | `@stellar/varial-sdk` | ^7.0.0 |
| ORM | Prisma Client / Prisma CLI | 6.19.3 |
| Database | SQLite (WAL mode enabled at startup) | — |
| Contracts | Rust + `soroban-sdk` | 30.1.0 |
| Contract target | `wasm32v1-none` | — |

### Tooling

`vitest` 3.2.4 (tests), `eslint` 8.57.1 + `eslint-config-next` 15.5.31 (lint), `tailwindcss`/`postcss`/`autoprefixer` (build), `dotenv` 16.6.1 (chain setup script), `cargo` (contract tests and builds).

### AI provider

OpenRouter's stateless Responses API (`POST {OPENROUTER_BASE_URL}/responses`) through a small provider boundary (`src/server/ai`), separate from invoice extraction and validation (`src/server/services/ai-service.ts`). Free models only; no paid fallback.

Runtime observed during the recorded demo run: `nvidia/nemotron-3.5-super-vl:free`.

---

## 9. Supported Assets & Networks

### Networks

| Network | Status | RPC | Horizon | Passphrase |
| --- | --- | --- | --- | --- |
| **Testnet** | **Supported and live** | `https://soroban-testnet.stellar.org` | `https://horizon-testnet.stellar.org` | `Test SDF Network ; September 2015` |
| Mainnet | Not deployed; code path exists | Must be set explicitly via `STELLAR_RPC_URL` | `https://horizon.stellar.org` (default) | `Public Global Stellar Network ; September 2015` (default) |
| Custom | Supported via env | `STELLAR_RPC_URL` | `STELLAR_HORIZON_URL` | `STELLAR_NETWORK_PASSPHRASE` |

Kendali validates configuration at startup and fails with an explicit list of missing or invalid variables rather than falling back to a wrong network.

### Assets

| Asset | Testnet | Mainnet | Notes |
| --- | --- | --- | --- |
| **XLM** (native) | Supported | Supported | Wrapped as a Stellar Asset Contract for the treasury |
| **USDC** | Supported | Supported | Issued by Circle; issuer is configurable via `USDC_ISSUER` |

Default issuers built into `src/server/config.ts`:

- Testnet USDC: `GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5`
- Mainnet USDC: `GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN`

Constraints:

- **One asset per treasury**, chosen at creation, and **one treasury per owner**.
- USDC flows require a funded account with a USDC trustline. Get testnet USDC from <https://faucet.circle.com> after adding the trustline.
- The verified testnet run covers both XLM and USDC treasuries (see [Verified testnet activity](#verified-testnet-activity)).
- Amounts are stored and compared as integer stroops; the app never does floating-point arithmetic on money (`src/domain/money.ts`).

---

## 10. Security Architecture

### 10.1 Keys and custody

- **Non-custodial.** Kendali never asks for, receives, or stores a private key. Owner and agent transactions are signed client-side by the wallet or by the agent's own Stellar key.
- **Agent API keys** are `kd_` + 32 random bytes (64 hex characters), shown **once** at registration or rotation, and stored only as a SHA-256 hash. A lost key is rotated, not recovered.
- **Demo wallet** keys are generated in the browser and kept in `localStorage`. The feature is hidden outside testnet and is for demos only.

### 10.2 Authentication and sessions

- SEP-10-style challenge: `ManageData` nonce, signed by the wallet, **never submitted** to the network.
- Challenge TTL is 300 seconds; challenges are single-use (`consumedAt`) and stored in SQLite.
- Session is an HS256 JWT (`SESSION_SECRET` ≥ 32 characters) in an httpOnly `kendali_session` cookie, valid for 7 days.
- Every user row carries a `sessionEpoch` that is incremented on sign-out and checked against the database on **every** request. A captured copy of a cookie becomes useless the moment the user signs out.
- `APP_URL` is used for origin checks; a mismatched `APP_URL` causes same-origin POSTs to be rejected by design.

### 10.3 Authorization

- **On-chain authority.** Policy limits, agent mandates, pause state, allocation rules, and replay protection (`ExecutedRef`) are enforced inside the treasury contract. The application layer cannot bypass them.
- **Signer verification.** On submit, Kendali verifies the transaction hash and the expected signer before broadcasting.
- **Scope separation.** Agents cannot modify policies, allocate, withdraw, or pause. AI cannot sign or authorize anything.
- **Approval threshold.** Payments at or above the threshold require an explicit owner approval; an agent attempting to execute one receives `409 OWNER_APPROVAL_REQUIRED`.

### 10.4 AI trust boundary

The AI only extracts fields. It never signs, submits, or authorizes a payment and cannot change policies. Concretely:

- Requests use `text.format` with `json_schema` and `provider.require_parameters: true`, so endpoints that would drop structured outputs or image input are never selected.
- PDFs use `input_file` with the free `cloudflare-ai` parser plugin — never the paid default `mistral-ocr`.
- Every response is validated with Zod. Extra fields (for example `approved` or `override_policy`) are rejected, and any invalid or guessed Stellar address is discarded and flagged as uncertain.
- Prompt-injection attempts inside an invoice cannot change a policy or move funds: a proposal created from extraction still goes through server-side policy evaluation and always starts as `PENDING_APPROVAL`.
- Technical details stay in server logs without keys or invoice contents.

### 10.5 Input validation and transport

- All request bodies and configuration are validated with Zod; the app fails fast with an explicit list of issues.
- Security headers set in `next.config.ts` for every path:

  | Header | Value |
  | --- | --- |
  | `Content-Security-Policy` | `default-src 'self'`; `script-src 'self' 'unsafe-inline'` (adds `'unsafe-eval'` in dev only); `style-src 'self' 'unsafe-inline'`; `img-src 'self' data: blob:`; `font-src 'self' data:`; `connect-src 'self'`; `frame-ancestors 'none'`; `base-uri 'self'`; `form-action 'self'`; `object-src 'none'` |
  | `X-Content-Type-Options` | `nosniff` |
  | `X-Frame-Options` | `DENY` |
  | `Referrer-Policy` | `strict-origin-when-cross-origin` |
  | `Permissions-Policy` | `camera=(), microphone=(), geolocation=()` |
  | `Cross-Origin-Opener-Policy` | `same-origin` |
  | `X-DNS-Prefetch-Control` | `off` |

- `poweredByHeader: false` removes the `X-Powered-By` banner.
- Because `connect-src` stays `'self'`, all Soroban RPC and Horizon calls are proxied by the server; the browser never talks to an RPC endpoint directly.

### 10.6 Abuse resistance

Durable fixed-window counters live in the `RateLimitBucket` SQLite table, so limits survive restarts and hold across instances:

| Scope | Limit |
| --- | --- |
| AI extraction | 20 per hour per user, plus 3× per IP |
| Agent API | 30 per minute per agent |
| Auth challenge | 30 per minute per IP, plus 10 per minute per address |
| Auth verify | 30 per minute per IP |
| Demo wallet funding | 5 per 10 minutes per IP |
| Public receipt | 60 per minute per IP |

Client address resolution: the hop nearest this server is trusted by default. `X-Forwarded-For` is only trusted left-most when `TRUST_PROXY=true`, which should be set **only** when a reverse proxy overwrites the header.

### 10.7 Concurrency and integrity

- Unique `activeKey` claims prevent two concurrent actions for the same payment, owner, or treasury.
- Idempotency keys are scoped per treasury: replaying the same key returns the existing payment; a different payload with the same key returns `409`.
- Confirmed side effects are applied once in a database transaction, and the result is persisted so polling and submit responses agree.
- The health endpoint logs raw driver and RPC errors server-side and returns stable codes instead of leaking paths, hostnames, or credentials.

### 10.8 What is *not* claimed

- No third-party security audit has been performed.
- No bug bounty exists.
- No mainnet funds are at risk because no mainnet deployment exists.
- The demo wallet is explicitly not safe for real funds.

---

## 11. Compliance & Regulatory Considerations

> **This section is informational and is not legal, tax, or compliance advice.** Consult qualified counsel before operating anything that touches real funds.

### Current posture

- **Testnet only.** The deployment at <https://kendali-production.up.railway.app> runs on Stellar testnet. Testnet XLM and testnet USDC have no monetary value and cannot be redeemed. No real customer funds are held, moved, or custodied.
- **Non-custodial.** Kendali never holds private keys and never has unilateral ability to move a user's funds. Every movement requires a signature produced by the owner's wallet or by an agent's own key, inside limits the owner set on-chain.
- **No fiat on-ramp, off-ramp, or exchange.** Kendali does not convert between fiat and digital assets, does not operate a trading venue, and does not provide investment advice.
- **No KYC/AML program.** Because there are no real funds and no mainnet deployment, no customer onboarding or identity verification flow exists. This is a deliberate scope limit, not an oversight.

### Design choices that reduce compliance surface

- **Owner-signed authorization** for every privileged action (treasury creation, policy change, withdrawal, allocation, pause), so authority is traceable to a specific Stellar account.
- **On-chain enforcement** of limits, thresholds, allowed hours, and recipient allowlists, which produces a tamper-evident record of what was permitted at the time of each payment.
- **Immutable audit trail.** Every confirmed payment produces a receipt bound to a transaction hash and ledger, and policy changes are versioned with the transaction hash that applied them. This is the raw material an auditor or accountant would need.
- **Explicit failure.** The system returns named errors (`PerTxLimitExceeded`, `ApprovalRequired`, `RecipientNotAllowed`, …) instead of silently succeeding, and never fabricates balances, hashes, or AI output.
- **Revocable transparency.** Public receipt links expose only public on-chain data and can be revoked by the owner.

### Third-party dependencies to be aware of

- **USDC is issued by Circle.** Holding or transferring USDC is subject to Circle's terms and to the reserve and redemption arrangements behind the asset. Kendali does not issue, redeem, or guarantee USDC.
- **OpenRouter** processes invoice content for AI extraction. Invoice text and files leave the Kendali server for that request. Only enable the assistant with data you are comfortable sending to a third-party model provider, and note that free-tier models have their own data-handling terms.
- **Hosting and RPC providers** (Railway, Stellar RPC/Horizon endpoints) see operational metadata such as request timing and network traffic.

### Before any mainnet deployment

A mainnet launch would require, at minimum, an independent review of:

- Money-transmission, e-money, or payment-services licensing in every jurisdiction where users are located.
- AML/CFT obligations, including identity verification, sanctions screening of recipients, transaction monitoring, and record retention.
- Tax reporting and accounting treatment for automated treasury movements.
- Consumer-protection disclosures, terms of service, and a privacy policy covering invoice content sent to a model provider.
- An independent smart-contract audit of `kendali-treasury` and `kendali-factory`, plus a key-management review for the factory admin and deployer keys.
- Operational controls: incident response, key rotation, upgrade/migration procedure, and monitoring.

None of the above is implemented today. Mainnet support is a roadmap item, not a shipped feature.

---

## 12. Project Structure

```text
kendali/
├── contracts/                        # Soroban contracts (Rust workspace)
│   ├── Cargo.toml                    # workspace + release profile
│   ├── kendali-treasury/
│   │   └── src/{lib.rs,test.rs}      # 804 LOC + 23 tests
│   └── kendali-factory/
│       └── src/{lib.rs,test.rs}      # 154 LOC + 6 tests
├── docs/screenshots/                 # Screenshots of the live testnet app
├── prisma/
│   ├── schema.prisma                 # 12 models
│   └── migrations/                   # 3 migrations
├── scripts/
│   └── setup-chain.mjs               # deploy factory + write .env.local
├── src/
│   ├── app/
│   │   ├── (app)/                    # authenticated pages
│   │   │   ├── treasury/  policies/  assistant/
│   │   │   ├── payments/  allocation/
│   │   │   ├── receipts/  receipts/[id]/
│   │   │   └── agents/
│   │   ├── r/[token]/                # public receipt page
│   │   ├── api/                      # 46 route handlers
│   │   ├── layout.tsx  globals.css
│   ├── components/
│   │   ├── feature/                  # page-level clients + feature cards/modals
│   │   ├── layout/AppShell.tsx
│   │   └── ui/                       # Button, Card, Badge, Modal, Field, Alert…
│   ├── domain/                       # pure logic (money, policy, payment, allocation)
│   ├── lib/                          # client helpers (api, dto, format, status, wallet)
│   └── server/
│       ├── ai/                       # OpenRouter provider boundary
│       ├── services/                 # 13 domain services
│       ├── stellar/                  # client, encoding, errors, reads, ttl
│       ├── auth.ts  config.ts  db.ts  http.ts  rate-limit.ts  validation.ts
├── tests/                            # 20 Vitest files, 263 tests
├── DESIGN.md                         # brand and design reference
├── next.config.ts                    # CSP + security headers
├── .env.example
├── LICENSE                           # MIT
└── package.json
```

### API surface

46 route handlers under `src/app/api`:

| Group | Endpoints |
| --- | --- |
| Auth | `auth/challenge`, `auth/verify`, `auth/me`, `auth/logout` |
| Config & health | `config`, `health` |
| Treasury | `treasury`, `treasury/prepare`, `treasury/deposit/prepare`, `treasury/withdraw/prepare`, `treasury/pause/prepare`, `treasury/renew` |
| Policies | `policies`, `policies/prepare` |
| Payments | `payments`, `payments/preview`, `payments/[id]`, `payments/[id]/prepare`, `payments/[id]/reject`, `assistant/payments` |
| Actions | `actions/[id]`, `actions/[id]/submit` |
| Allocations | `allocations`, `allocations/preview`, `allocations/execute/prepare`, `allocations/rules/prepare`, `allocations/rules/clear` |
| Receipts | `receipts`, `receipts/[id]`, `receipts/[id]/verify`, `receipts/[id]/share`, `public/receipts/[token]` |
| Agents | `agents`, `agents/[id]/activate`, `agents/[id]/pause`, `agents/[id]/revoke`, `agents/[id]/update`, `agents/[id]/rotate-key` |
| Agent API | `agent/me`, `agent/payments`, `agent/payments/[id]`, `agent/payments/[id]/execute`, `agent/actions/[id]`, `agent/actions/[id]/submit` |
| AI | `ai/extract-invoice` |
| Demo | `demo/fund` |

### Agent API

All agent endpoints require `Authorization: Bearer kd_<64 hex>` (the key is shown once at registration). Requests are rate-limited per agent; non-active agents receive `403 AGENT_NOT_ACTIVE`.

| Method & path | Purpose |
| --- | --- |
| `GET /api/agent/me` | Agent profile, mandate, and treasury info |
| `GET /api/agent/payments` | List the agent's payment proposals |
| `POST /api/agent/payments` | Create a payment proposal (`recipient`, `amount`, `description`, optional `invoiceReference`, `idempotencyKey`) |
| `GET /api/agent/payments/[id]` | Payment status and policy evaluation |
| `POST /api/agent/payments/[id]/execute` | Prepare an on-chain execution for an `APPROVED` payment (returns unsigned `xdr`, `actionId`, `hash`) |
| `GET /api/agent/actions/[id]` | Action status |
| `POST /api/agent/actions/[id]/submit` | Submit the agent-signed transaction (`{ "signedXdr": "..." }`) |

Example:

```bash
# 1. Propose a payment
curl -X POST http://localhost:3000/api/agent/payments \
  -H "Authorization: Bearer kd_..." -H "Content-Type: application/json" \
  -d '{"recipient":"G...","amount":"12.5","description":"API usage","idempotencyKey":"inv-1042"}'

# 2. If the payment is APPROVED (active agent, canExecute, inside per-tx/daily mandate,
#    below the owner-approval threshold and within policy), prepare execution
curl -X POST http://localhost:3000/api/agent/payments/<paymentId>/execute \
  -H "Authorization: Bearer kd_..."

# 3. Sign the returned `xdr` with the agent's Stellar key and submit it
curl -X POST http://localhost:3000/api/agent/actions/<actionId>/submit \
  -H "Authorization: Bearer kd_..." -H "Content-Type: application/json" \
  -d '{"signedXdr":"AAAA..."}'

# 4. Poll until CONFIRMED / FAILED / EXPIRED
curl http://localhost:3000/api/agent/actions/<actionId> -H "Authorization: Bearer kd_..."
```

Payments that exceed the agent mandate or the owner-approval threshold are stored as `PENDING_APPROVAL`; executing them as an agent returns `409 OWNER_APPROVAL_REQUIRED` and the owner must approve and execute from the dashboard. Idempotency keys are scoped per treasury: replaying the same key returns the existing payment, and a different payload with the same key returns `409`.

---

## 13. Getting Started

### Prerequisites

- **Node.js ≥ 20.9** and npm (verified on Node 24.18.0 / npm 11.16.0).
- Rust with the `wasm32v1-none` target — **only** needed to build or deploy contracts.
- A Stellar wallet browser extension (via `@stellar/varial-sdk`) — optional on testnet, since the demo wallet can sign in for you.

### 1. Install dependencies

```bash
npm install
```

`postinstall` runs `prisma generate`.

### 2. Configure environment

Create `.env.local` from `.env.example` and set at least:

```env
DATABASE_URL="file:./dev.db"
SESSION_SECRET="<at least 32 random characters>"
KENDALI_FACTORY_CONTRACT_ID="<C... contract id>"
```

You can reuse the factory already deployed on testnet for this project:

```env
KENDALI_FACTORY_CONTRACT_ID="CDFYUGXA5COZLPCNFVPEKVK7OZGHHSCZ7MPAZ7KXK4IUGB56H7LTTSCL"
```

…or deploy your own (step 4). The app validates configuration at startup and fails with an explicit list of missing/invalid variables.

Generate a session secret:

```bash
node -e "console.log(require('crypto').randomBytes(48).toString('hex'))"
```

### 3. Apply the database migration

The Prisma CLI reads `.env` (not `.env.local`), so create `.env` containing `DATABASE_URL="file:./dev.db"` (or export it in your shell), then:

```bash
npm run db:migrate
```

### 4. Optional — deploy your own factory on testnet

```bash
rustup target add wasm32v1-none
npm run contract:build
npm run chain:setup
```

`chain:setup` generates a deployer key, funds it via Friendbot, uploads both WASMs, deploys the factory, and writes `KENDALI_FACTORY_CONTRACT_ID`, wasm hashes, `SESSION_SECRET`, and `STELLAR_DEPLOYER_SECRET` to `.env.local`.

### 5. Optional — enable the AI assistant

Create an API key at <https://openrouter.ai/settings/keys> and set `OPENROUTER_API_KEY` in `.env.local`. Without it the assistant returns `503 AI_NOT_CONFIGURED`; nothing is fabricated. `OPENAI_API_KEY` and `GEMINI_API_KEY` are not used.

### 6. Start the app

```bash
npm run dev
```

Open `http://localhost:3000`, connect a Stellar wallet (browser extension via `@stellar/varial-sdk`), and sign in. On testnet, fund an owner account with XLM via Friendbot (<https://friendbot.stellar.org>) and get testnet USDC from <https://faucet.circle.com> (add the USDC trustline first).

No wallet extension? Choose **Try demo wallet** on the sign-in panel: Kendali creates a testnet burner keypair in this browser, funds it from Friendbot through a rate-limited server route, and signs the same real testnet transactions. The secret stays in the browser's `localStorage`, and the feature is hidden outside testnet.

For a production build, run `npm run build && npm start`; `start` applies pending Prisma migrations before serving.

### Deploy

This repository's live testnet deployment runs on Railway at <https://kendali-production.up.railway.app>.

Kendali keeps its state in SQLite, so it needs a persistent filesystem. Serverless platforms without a disk (Vercel, Netlify) are not supported: the database would reset on every cold start. Railway or Render with a persistent disk works.

#### Railway

1. Create a project from this GitHub repository.
2. Add a volume mounted at `/data`.
3. Set the variables:
   - `DATABASE_URL=file:/data/kendali.db`
   - `APP_URL=https://<your-domain>` — must match the public origin exactly, or same-origin checks reject POSTs
   - `SESSION_SECRET` — at least 32 random characters
   - `KENDALI_FACTORY_CONTRACT_ID=CDFYUGXA5COZLPCNFVPEKVK7OZGHHSCZ7MPAZ7KXK4IUGB56H7LTTSCL`
   - optional: `OPENROUTER_API_KEY` to enable the AI assistant
4. Generate a public domain (Settings → Networking), then set `APP_URL` to it and redeploy.
5. Set the health check path to `/api/health` and keep one replica: SQLite allows a single writer.

`npm start` runs `prisma migrate deploy` before `next start`, so the schema is created on the volume at first boot. Leave `TRUST_PROXY` unset; the default trusts the address added by the platform's proxy.

#### Render

Create a Web Service with build command `npm ci && npm run build`, start command `npm start`, a disk mounted at `/data` (paid instance), and the same variables. Leave `TRUST_PROXY` unset.

---

## 14. Environment Variables

| Variable | Required | Default | Notes |
| --- | --- | --- | --- |
| `DATABASE_URL` | yes | — | SQLite URL, e.g. `file:./dev.db` |
| `SESSION_SECRET` | yes | — | ≥ 32 characters |
| `KENDALI_FACTORY_CONTRACT_ID` | yes | — | Valid `C...` Soroban contract ID |
| `APP_URL` | no | `http://localhost:3000` | Public origin used for origin checks |
| `STELLAR_NETWORK` | no | `testnet` | `testnet`, `mainnet`, or `custom` |
| `STELLAR_RPC_URL` | mainnet/custom | testnet RPC | Must be set explicitly for mainnet/custom |
| `STELLAR_HORIZON_URL` | custom | network default | |
| `STELLAR_NETWORK_PASSPHRASE` | custom | network default | |
| `STELLAR_EXPLORER_BASE` | custom | network default | |
| `USDC_ISSUER` | custom | network default | Testnet/mainnet issuer defaults built in |
| `OPENROUTER_API_KEY` | no | — | Enables AI invoice extraction. Server-side only; never expose to the browser |
| `OPENROUTER_BASE_URL` | no | `https://openrouter.ai/api/v1` | Must be an `https://` URL without credentials, query, or hash |
| `OPENROUTER_MODEL` | no | `openrouter/free` | Must be `openrouter/free` or a free model ID ending in `:free`; paid models are rejected at startup |
| `AI_RATE_LIMIT_PER_HOUR` | no | `20` | Per user and per IP, stored in SQLite |
| `AGENT_RATE_LIMIT_PER_MINUTE` | no | `30` | Per agent, stored in SQLite |
| `TRUST_PROXY` | no | `false` | Set `true` only when a reverse proxy overwrites `X-Forwarded-For` |

Never commit `.env`, `.env.local`, database files, or generated deployer secrets. `.gitignore` excludes them by default.

### AI Payment Assistant (OpenRouter)

The assistant calls OpenRouter's stateless Responses API (`POST {OPENROUTER_BASE_URL}/responses`) through a small provider boundary (`src/server/ai`), separate from invoice extraction and validation (`src/server/services/ai-service.ts`). Requests use `text.format` with `json_schema`, `provider.require_parameters: true` (so endpoints that would drop structured outputs or image input are never selected), and `input_file` PDFs with the free `cloudflare-ai` parser plugin (never the paid default `mistral-ocr`). The response's `model` field is returned to the UI so the actual model used is visible.

- **Reasoning is disabled by default.** Invoice extraction is a transcription task, and reasoning tokens count against `max_output_tokens` while adding 30–50 seconds of latency (live tests: ~5s with `reasoning: { enabled: false }` vs ~42–50s with default reasoning on a free reasoning model). Kendali sends `reasoning: { enabled: false }` and retries once without the field if a pinned model mandates reasoning (for example `z-ai/glm-5.3:free` rejects it with HTTP 400). `max_output_tokens` is 16,384 and the request timeout is 90 seconds, so a mandatory-reasoning model still has room to finish.
- **Free models only.** `openrouter/free` is the default and filters for models that support image understanding and structured outputs. Every request is validated with Zod; extra fields (for example `approved` or `override_policy`) are rejected, and any invalid or guessed Stellar address is discarded and flagged as uncertain.
- **Pinning a verified free model.** If `openrouter/free` cannot serve a request, Kendali returns an explicit `AI_MODEL_UNSUPPORTED` / `AI_MODEL_UNAVAILABLE` error (no silent paid fallback). Set `OPENROUTER_MODEL` to a free model verified against `GET /api/v1/models`:
  - `nvidia/nemotron-3.5-super-vl:free` — text + image + video input, `structured_outputs`, 1,000,000-token context (use for image/PDF-heavy invoices).
  - `z-ai/glm-5.3:free` — text input, `structured_outputs`, 1,048,576-token context, reasoning is mandatory.
  - `prime-intellect/intellect-4:free`, `liquid/lfm-3-1.7b:free` — text input, `structured_outputs`.
- **Free-tier limits.** `:free` models are limited to about 20 requests/minute and 50 requests/day (1,000/day after purchasing 10 credits). Rate limits return `429 AI_RATE_LIMITED` with `Retry-After` when provided; 401/402/403, overload, timeout, unsupported input, empty or invalid output, and network failures each return a distinct explicit error while technical details stay in server logs without keys or invoice contents. Upstream provider failures (for example `503 Provider returned error` from a free vision endpoint whose content-safety screening is down) surface as `503 AI_PROVIDER_UNAVAILABLE`; the upstream provider name and message are recorded in the server log only.
- **Trust boundary.** The AI only extracts fields. It never signs, submits, or authorizes a payment and cannot change policies. A proposal created from extraction still goes through the existing server-side policy evaluation and always starts as `PENDING_APPROVAL`.

---

## 15. Development Workflow

### Scripts

| Script | Command | Purpose |
| --- | --- | --- |
| `npm run dev` | `next dev` | Local dev server on `:3000` |
| `npm run build` | `next build` | Production build |
| `npm start` | `prisma migrate deploy && next start` | Apply migrations, then serve |
| `npm run lint` | `next lint` | ESLint (Next.js config) |
| `npm run typecheck` | `tsc --noEmit` | Type check without emitting |
| `npm test` | `vitest run` | Run the full test suite once |
| `npm run test:watch` | `vitest` | Watch mode |
| `npm run db:generate` | `prisma generate` | Regenerate the Prisma client |
| `npm run db:push` | `prisma db push` | Push schema without a migration (local prototyping) |
| `npm run db:migrate` | `prisma migrate deploy` | Apply pending migrations |
| `npm run db:studio` | `prisma studio` | Browse the local database |
| `npm run contract:build` | `cargo build --manifest-path contracts/Cargo.toml --target wasm32v1-none --release` | Build contract WASMs |
| `npm run contract:test` | `cargo test --manifest-path contracts/Cargo.toml` | Run Rust contract tests |
| `npm run chain:setup` | `node scripts/setup-chain.mjs` | Deploy factory to testnet and write `.env.local` |

### Conventions

- **Money is integer stroops.** All amount handling goes through `src/domain/money.ts`; never use floating point for balances, limits, or splits.
- **Domain logic is pure.** `src/domain/*` has no I/O, which is why it can be unit-tested directly. Server services in `src/server/services/*` orchestrate I/O and persistence around it.
- **Chain writes go through prepared actions.** Do not submit a transaction from a route handler; use the `PREPARED → SUBMITTING → SUBMITTED → CONFIRMED` flow so retries, reconciliation, and side effects stay consistent.
- **No fabricated state.** If a value is unknown, return an explicit error or an empty state. Never invent a balance, hash, or AI result.
- **Schema changes ship with a migration.** Use `prisma migrate dev` locally and commit the generated migration.
- **UI follows `DESIGN.md`** — the lime/sage/ink palette, Inter, and 24px radii.

### Local checks before a commit

```bash
npm run typecheck
npm run lint
npm test
npm run contract:test
npm run build
```

### Working on contracts

```bash
rustup target add wasm32v1-none
npm run contract:test
npm run contract:build
```

After changing a contract, redeploy the factory (or the treasury WASM it points at) and update `KENDALI_FACTORY_CONTRACT_ID`. Existing treasuries keep running the WASM they were deployed with.

---

## 16. Testing

### Current status

| Suite | Command | Result |
| --- | --- | --- |
| Vitest | `npm test` | **263 tests passing** across 20 files |
| Treasury contract | `npm run contract:test` | **23 tests passing** |
| Factory contract | `npm run contract:test` | **6 tests passing** |
| Types | `npm run typecheck` | clean |
| Lint | `npm run lint` | clean |
| Production build | `npm run build` | succeeds |

### What the tests cover

**Domain logic** — `money.test.ts` (stroop math, parsing, formatting), `policy.test.ts` (limit evaluation, approval thresholds, allowed hours including overnight wrap), `payment.test.ts` (the payment state machine and terminal states), `allocation.test.ts` (largest-remainder splits, exact-total conservation), `encoding.test.ts`, `stellar-errors.test.ts`.

**Server and config** — `config.test.ts` (env validation, network defaults, asset derivation, free-model enforcement), `openrouter.test.ts` (38 tests: provider boundary, structured outputs, reasoning fallback, error mapping), `ai-extraction.test.ts` (schema validation, injection resistance, address validation), `ai-payment-security.test.ts` (AI proposals cannot skip approval), `http.test.ts`, `wallet.test.ts`, `demo-wallet.test.ts`.

**Integration (real SQLite, mocked chain)** — `payment-service.integration.test.ts`, `action-service.integration.test.ts`, `pending-action.integration.test.ts`, `agent-service.integration.test.ts`, `allocation-service.integration.test.ts`, `receipt-service.integration.test.ts`, `ttl.integration.test.ts`. These exercise the prepared-action lifecycle, single-flight claims, idempotency, side-effect application, and TTL renewal.

**Contracts (Rust)** — treasury: per-transaction and daily limits, UTC-midnight reset, allowed hours including overnight wrap, recipient allowlist, approval threshold, pause semantics (blocks payments, not deposits), agent mandate limits, inactive/non-executing agent rejection, agent removal, replay protection, policy validation, owner withdrawal not being policy-limited, deposit accounting, allocation splits with largest remainder, instance TTL extension, and executed-reference TTL renewal. Factory: deployment, per-owner lookup, admin-only configuration.

### Manual verification against testnet

Automated tests mock the network. The flows were additionally verified end-to-end on Stellar testnet against the deployed app — see the transaction table below.

### Verified testnet activity

Each hash is a successful testnet transaction (explorer links use `stellar.expert/explorer/testnet`).

| Action | Transaction |
| --- | --- |
| Deploy factory | [`eae719c6…`](https://stellar.expert/explorer/testnet/tx/eae719c65661254c58531b0d4336da6df7a0fc2f286c4830b66333bf39af61cd) — ledger 6368427 |
| Create USDC treasury | [`a33f7b66…`](https://stellar.expert/explorer/testnet/tx/a33f7b66edd45a719819bf818d0dd34101028b212ed4e4cc105f414ae512bbd8) — ledger 6368911 |
| Create XLM treasury | [`ed6a2f9c…`](https://stellar.expert/explorer/testnet/tx/ed6a2f9c024f0903be23b3f74ae8353806f7e15b3900702a06fe99ac6b83c8d4) — ledger 6368824 |
| Deposit | [`8983682e…`](https://stellar.expert/explorer/testnet/tx/8983682e8a1640302ece9bcb2e14f7e31465dcfd02d4c1a00779cd59187c4631) — ledger 6368912 |
| Withdraw | [`13410718…`](https://stellar.expert/explorer/testnet/tx/134107182e40f627b19a3193423568aff31c906895c97a72efd679ec2117233b) — ledger 6368913 |
| Update policy | [`5e97050a…`](https://stellar.expert/explorer/testnet/tx/5e97050ad163f6e71dd506a6f318c9e01c839d4dfa6ec4d136441797b5212f58) — ledger 6368918 |
| Pay | [`7f334ad6…`](https://stellar.expert/explorer/testnet/tx/7f334ad61c40f4db7ed0eba13b10b0fea76b65a8b2ce7ad8d3b263b154cf5836) — ledger 6369262 |
| Set agent | [`138e5dd5…`](https://stellar.expert/explorer/testnet/tx/138e5dd50dd125353f835c27f8154466f1da11e976879b9f2eb9045d4e31df2c) — ledger 6369264 |
| Execute allocation | [`afbad15d…`](https://stellar.expert/explorer/testnet/tx/afbad15da141635466224b701ac39c621210f151ce539692b93ec386fe899c8d) — ledger 6368920 |
| Renew TTL | [`d8749c7d…`](https://stellar.expert/explorer/testnet/tx/d8749c7d77e3b6afb4dd583499b6841a020b78cf1b009781df7db7748c0c7ab6) — ledger 6369742 |
| Create XLM treasury (demo wallet, live site) | [`348ed0c3…`](https://stellar.expert/explorer/testnet/tx/348ed0c314d8c7bb6e5c6956aa7f245c5b22e6231a5579296116aeeaed9e74d8) — ledger 6381856 |
| Deposit 100 XLM (demo wallet, live site) | [`b63eeaed…`](https://stellar.expert/explorer/testnet/tx/b63eeaedf12e01562d8f5c9fe49ea2e7e90004e56a05dd4288290679c2725eb0) — ledger 6381860 |

**The demo session shown in the screenshots** (owner `GAQGMV7UFS7MFR76B7UTWCCEKZL7722FATRKK66A62NAMDRFEPXVIVVY`, treasury `CCIWOGC4NSXWXLIZYEPSVWEYKGNVYYNJ5L5FAEQJXNJPD2QBIJI7SALJ`, agent `GAZKAS452N4PAGBCN75PAPWSGAPQAPBMZT5O2WQTZKR2UDAHNVHSHQJH`, recipient `GAXAXIHE7HTW23WGQ4MIJ457ZBPDUCEJN6SPXVCJAXN2JGDWRJ4E4BFX`):

| Step | Transaction | Ledger | Detail |
| --- | --- | --- | --- |
| Fund owner via Friendbot | [`916b9490…`](https://stellar.expert/explorer/testnet/tx/916b9490535e700f9cd77bc58f845b40088d9ba391cf2ed2d38c62056f711b97) | 6382092 | `create_account`, 10,000 XLM |
| Create treasury + policy v1 | [`cb5e7a4f…`](https://stellar.expert/explorer/testnet/tx/cb5e7a4f397ba70e54b720b74bf96da7009994cc5f451681d65fefe5e392ecce) | 6382094 | factory `create_treasury` |
| Deposit 100 XLM | [`df681e0a…`](https://stellar.expert/explorer/testnet/tx/df681e0aa0fae2190c991c6193030232fe9571ea32fe9468856107a0af0a0aed) | 6382096 | owner → treasury, 100.0000000 XLM |
| Register agent | [`4b68be2b…`](https://stellar.expert/explorer/testnet/tx/4b68be2b56be9901127a4ddbb3f857dfb608f49b4200412d52a0d6640fab7b72) | 6382132 | `set_agent` |
| Activate agent mandate | [`91042b0d…`](https://stellar.expert/explorer/testnet/tx/91042b0d9b0c5610426360a1f03053e1d86148fca5e1969ca337f634d6a475b2) | 6382138 | on-chain mandate limits |
| Agent payment 3.5 XLM | [`ba6bdcfc…`](https://stellar.expert/explorer/testnet/tx/ba6bdcfcfbbe0b11919ab2a43dccc4654c9850a8080749cfea0feb3feded7754) | 6382155 | treasury → recipient, 3.5000000 XLM |
| Update policy to v2 | [`39f3c955…`](https://stellar.expert/explorer/testnet/tx/39f3c955a083605a2ba42d2c50066254ec7745d9d5baad1fe5e5a0b665823983) | 6382198 | `configure_policy` |
| AI-assisted payment 6.5 XLM | [`2b86a7f3…`](https://stellar.expert/explorer/testnet/tx/2b86a7f3c7c55ddb522fda100098caaf7efe910ae78224253f8696b7768a7b02) | 6382427 | treasury → recipient, 6.5000000 XLM |

**A full demo-wallet session on the live site** (owner `GDUEHWZP5H47CC2KGFNVGNIUYFM2GFTYXCSNV3CMSDJZDB6ITQ6364VV`, treasury `CA7UFRCINZBP6HBWQM54ZH5UEKJHR2Z3APEFJPSFWR7AFHTJAO2USZXS`, recipient `GAXAXIHE7HTW23WGQ4MIJ457ZBPDUCEJN6SPXVCJAXN2JGDWRJ4E4BFX`). Every step was performed through the deployed UI:

| Step | Transaction | Ledger | Detail |
| --- | --- | --- | --- |
| Fund owner via Friendbot | [`90c8f7ef…`](https://stellar.expert/explorer/testnet/tx/90c8f7efe5c328ba17da1f9151f8be5990b9c4fe3f037949e3dd1a2713c9de0c) | 6388205 | `create_account`, 10,000 XLM |
| Create treasury + policy | [`91c0f436…`](https://stellar.expert/explorer/testnet/tx/91c0f4364864c279fafa1780f1475ac131e07a60389944f5d550f55212831983) | 6388207 | factory `create_treasury` |
| Deposit 100 XLM | [`c782d2a7…`](https://stellar.expert/explorer/testnet/tx/c782d2a74dfbc6f95358b421ca78dac2f85de2a92b7c5a4b18d1af06a15ac081) | 6388210 | owner → treasury, 100.0000000 XLM |
| Pay 6.5 XLM | [`0aa3b776…`](https://stellar.expert/explorer/testnet/tx/0aa3b77671e2b9e165a64468d1b8e347c23de69a44e562e07b0e6a8f00c27f22) | 6388213 | treasury → recipient, 6.5000000 XLM |

---

## 17. Roadmap

Everything in this section is **not yet built**. No dates are promised, and nothing here is claimed as a current feature.

### Mainnet readiness

- Deploy the factory and treasury WASM to Stellar mainnet with a pre-funded deployer (not Friendbot) and an explicit `STELLAR_RPC_URL`.
- Independent smart-contract audit of both contracts and a key-management review for the factory admin.
- KYC/AML and licensing review for the jurisdictions served; terms of service and privacy policy.
- Multi-replica support — SQLite is a single-writer store, so horizontal scaling needs a server database.
- Monitoring, alerting, and an incident-response runbook.

### x402 and MPP integrations

- **x402** — agent-to-service payments over HTTP `402 Payment Required`, gated by the same on-chain treasury policy.
- **MPP** — machine payment protocol integration for agent-initiated settlement.

Both are roadmap items. Neither is integrated today; the current payment paths are the owner dashboard, the AI assistant, and the agent API described above.

### Richer multi-agent controls

- Multiple agents per treasury with per-agent policy overrides and shared daily budgets.
- Time-bounded mandates with automatic on-chain expiry.
- Per-recipient and per-category spend caps beyond the current single allowlist.
- Webhook notifications for agent payments awaiting approval.

### Expanded audit and reporting

- Exportable receipt ledger (CSV/JSON) for accounting.
- Policy-diff view showing exactly what changed between versions.
- A public read-only audit endpoint scoped to a treasury.
- Structured, tamper-evident audit log with retention controls.

### Developer experience

- OpenAPI specification for the Agent API.
- A published agent SDK and reference agent implementation.
- A local Soroban sandbox mode for contract development without testnet round-trips.

---

## 18. Limitations & Known Issues

### Scope limits

- **Testnet only.** No mainnet deployment. Testnet assets have no value.
- **One asset per treasury** (chosen at creation) and **one treasury per owner**.
- **Allocations and policy changes are owner-triggered only**; agents cannot allocate or modify policies.
- **x402 and MPP are not integrated.**

### AI assistant

- AI proposals always require owner approval. The provider call requires `OPENROUTER_API_KEY` (free models only); no key is included in this repository.
- Free model availability and rate limits vary. If `openrouter/free` cannot serve a request, you get an explicit error, not a paid fallback.
- Scanned image-only PDFs depend on the free `cloudflare-ai` parser quality.
- Invoice content leaves the server for the provider during extraction. Do not submit documents you are not permitted to share with a third party.

### Infrastructure

- **SQLite targets a single-instance deployment.** WAL mode is enabled at startup and rate limits are durable across restarts, but two replicas would not share a writer.
- Serverless platforms without a persistent disk (Vercel, Netlify) are not supported — the database would reset on every cold start.
- `APP_URL` must match the public origin exactly, or same-origin POSTs are rejected.
- **The hosted demo's database is not persisted across deploys.** The Railway service currently runs without an attached volume, so a redeploy starts from an empty SQLite file. On-chain state is unaffected — contracts, treasuries, and transactions live on Stellar testnet — but app-side rows (receipts, shared links, agent API keys, policy history) are lost. See [Deploy](#13-getting-started) for the volume setup that fixes this; every number and transaction in this README was verified against testnet and can be re-checked on Horizon.
- A returning demo wallet whose treasury was created before a redeploy will see "A treasury already exists for this account" when it tries to deploy again, because the factory contract still maps that owner to its on-chain treasury. Use a fresh browser profile, or attach the volume.

### Soroban specifics

- Treasury contract state has a time-to-live. The Treasury page shows the remaining lifetime and renews it through the permissionless keeper entrypoints; a treasury that is never renewed can be archived by the network until restored.
- The legacy factory `CBFOZZIGPOCFOLZLRBSMCC4Q6AVEEIWJP6NPN7YIHVY66AXCOWYDYCVL` lacks the TTL keeper entrypoints, so the app falls back to a read-only TTL extension for treasuries created before the upgrade.
- `chain:setup` targets testnet (Friendbot funding); mainnet requires a pre-funded deployer, an explicit `STELLAR_RPC_URL`, and your own factory deployment.

### Demo wallet

- The demo wallet is a browser-generated testnet burner stored in `localStorage`; it is for demos only and **never for real funds**. Each browser gets its own account, so demo visitors never share keys or treasuries. Clearing site data loses the key.

### Assets

- USDC flows require a funded account with a USDC trustline; the verified testnet run covers both XLM and USDC treasuries (see [Verified testnet activity](#verified-testnet-activity)).

### Security

- No third-party audit. See [Security Architecture](#10-security-architecture) for the controls that do exist and what is explicitly not claimed.

---

## 19. Contributing

Contributions are welcome. This is a small codebase with a strong bias toward "enforced on-chain, never fabricated".

### Before you start

- Open an issue describing the change, especially for anything touching `contracts/`, `src/server/services/`, or `src/domain/`.
- For security issues, do **not** open a public issue. Report privately to the repository owner so a fix can ship first.

### Ground rules

1. **Never fabricate state.** No mock balances, no placeholder hashes, no simulated success paths in production code. If a value is unknown, return an explicit error or empty state.
2. **Enforcement belongs in the contract.** Application checks are a convenience; a new spending rule must be enforced on-chain in `kendali-treasury` to count.
3. **Keep secrets out of the repo.** No `.env`, `.env.local`, API keys, session cookies, deployer secrets, or database files.
4. **Money is stroops.** No floating-point arithmetic on amounts.
5. **Tests are expected.** Add unit tests for domain logic and integration tests for service behaviour. Contract changes need Rust tests.
6. **Migrations ship with schema changes.** Commit the generated migration alongside `schema.prisma`.
7. **Follow `DESIGN.md`** for UI work.

### Pull request checklist

```bash
npm run typecheck
npm run lint
npm test
npm run contract:test
npm run build
```

- [ ] All checks pass locally.
- [ ] New behaviour is covered by a test.
- [ ] No secrets or generated artifacts are staged (`git status` is clean apart from intended files).
- [ ] README updated if a user-visible behaviour, env var, or endpoint changed.
- [ ] For contract changes: tests added in `contracts/*/src/test.rs` and the factory/WASM deployment note updated if needed.

### Commit style

Short imperative subject lines, for example `Add per-agent daily limit to the treasury contract` or `Verify signer on action submit`. Keep refactors separate from behaviour changes.

---

## 20. License

MIT — see [LICENSE](LICENSE).

Copyright (c) 2026 Kendali contributors.

---

**Links**

- Live app (Stellar testnet): <https://kendali-production.up.railway.app>
- Repository: <https://github.com/0xyudz/kendali>
- Stellar testnet explorer: <https://stellar.expert/explorer/testnet>
- Testnet factory contract: [`CDFYUGXA5COZLPCNFVPEKVK7OZGHHSCZ7MPAZ7KXK4IUGB56H7LTTSCL`](https://stellar.expert/explorer/testnet/contract/CDFYUGXA5COZLPCNFVPEKVK7OZGHHSCZ7MPAZ7KXK4IUGB56H7LTTSCL)
