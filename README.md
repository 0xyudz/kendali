# Kendali

**Your Money. Your Rules. Your AI.** Policy-controlled treasury execution for AI agents on Stellar.

Kendali lets a treasury owner define spending rules that are enforced on-chain by Soroban contracts, then let AI and autonomous agents propose or execute payments only inside those rules. Every executed payment produces a verifiable on-chain receipt.

## Features

- **Treasury** — deploy a per-owner Soroban treasury through the factory, deposit, withdraw, pause/resume, and view live on-chain balance.
- **Spending Policies** — per-transaction limit, daily limit, owner-approval threshold, active hours, and recipient allowlist stored in the treasury contract with version history. Every policy change is signed by the owner's wallet and applied on-chain.
- **AI Payment Assistant** — upload an invoice (PNG, JPEG, WebP, or PDF up to 10 MB) or paste its text for structured extraction through OpenRouter's free models (`openrouter/free` by default), review every field, and create a payment proposal. AI proposals always require owner approval and are never trusted as instructions.
- **Payment Executions** — owner, AI, and agent proposals with approve/reject, idempotent execution, agent mandate checks, explicit policy-violation errors, and receipts created on confirmation.
- **Revenue Allocation** — percentage rules stored on-chain, largest-remainder integer split, preview, and owner-triggered execution.
- **Receipts** — on-chain verification via Soroban RPC (Horizon fallback), shareable public links at `/r/<token>` that can be revoked, and Stellar Explorer links.
- **Agent Integration** — register an agent with a Stellar address and mandate, receive an API key once, rotate or revoke the key, activate/pause/revoke the mandate, and let agents create proposals and self-execute payments within their mandate via a bearer-token API.
- **Contract state lifetime** — the treasury page shows how long the contract instance stays live on Soroban and lets the owner call the permissionless keeper (`extend_instance_ttl` / `renew_executed_refs`) or restore archived state, so an idle treasury is not silently archived.

## Architecture

- **App**: Next.js 15 App Router (React 19, TypeScript, Tailwind) with server components for pages and route handlers under `src/app/api`. UI follows `DESIGN.md`.
- **Contracts**: `contracts/kendali-treasury` and `contracts/kendali-factory` (Rust, `soroban-sdk` 30). The factory deploys one treasury per owner and asset. Policy checks, agent limits, replay protection (`ExecutedRef`), and allocation splits are enforced inside the treasury contract, not only in the app.
- **Data**: Prisma 6 + SQLite (`prisma/schema.prisma`, migration in `prisma/migrations`). Private keys are never stored; only wallet addresses, API key hashes, and transaction state.
- **Auth**: SEP-10-style challenge transaction (`ManageData` nonce, signed by the wallet, never submitted) exchanged for an HS256 JWT in an httpOnly `kendali_session` cookie. Sessions carry a per-user epoch that is checked against the database on every request, so logout revokes existing tokens.
- **Stellar layer**: `src/server/stellar` builds, simulates, and submits transactions; `src/server/services` holds domain logic.
- **Prepared actions**: every state-changing chain call follows `PREPARED → SUBMITTING → SUBMITTED → CONFIRMED | FAILED | EXPIRED`. Submit verifies the transaction hash and signer; stuck or expired actions are reconciled; confirmed side effects are applied once in a transaction. Payments are idempotent per treasury + idempotency key, and a unique `activeKey` claim allows only one in-flight action per payment, per owner (treasury creation) and per treasury (allocation).
- **Rate limiting**: durable fixed-window counters in the `RateLimitBucket` SQLite table (AI extraction, agent API, auth challenges, public receipt links). Client address comes from `X-Forwarded-For`; only the hop nearest this server is trusted unless `TRUST_PROXY=true`.
- **UI pages**: `/treasury`, `/policies`, `/assistant`, `/payments`, `/allocation`, `/receipts`, `/agents`, plus `/r/[token]` for public receipts.

## Setup

Prerequisites: Node.js ≥ 20.9, npm. Rust with the `wasm32v1-none` target is only needed to build or deploy contracts.

1. Install dependencies:

   ```bash
   npm install
   ```

2. Create `.env.local` from `.env.example` and set at least:

   ```env
   DATABASE_URL="file:./dev.db"
   SESSION_SECRET="<at least 32 random characters>"
   KENDALI_FACTORY_CONTRACT_ID="<C... contract id>"
   ```

   You can reuse the factory already deployed on testnet for this project:

   ```env
   KENDALI_FACTORY_CONTRACT_ID="CBFOZZIGPOCFOLZLRBSMCC4Q6AVEEIWJP6NPN7YIHVY66AXCOWYDYCVL"
   ```

   or deploy your own (step 4). The app validates configuration at startup and fails with an explicit list of missing/invalid variables.

3. Apply the database migration. The Prisma CLI reads `.env` (not `.env.local`), so create `.env` containing `DATABASE_URL="file:./dev.db"` (or export it in your shell), then:

   ```bash
   npm run db:migrate
   ```

4. Optional — deploy your own factory on testnet:

   ```bash
   rustup target add wasm32v1-none
   npm run contract:build
   npm run chain:setup
   ```

   `chain:setup` generates a deployer key, funds it via Friendbot, uploads both WASMs, deploys the factory, and writes `KENDALI_FACTORY_CONTRACT_ID`, wasm hashes, `SESSION_SECRET`, and `STELLAR_DEPLOYER_SECRET` to `.env.local`.

5. Optional — enable the AI assistant by creating an API key at https://openrouter.ai/settings/keys and setting `OPENROUTER_API_KEY` in `.env.local`. Without it the assistant returns `503 AI_NOT_CONFIGURED`; nothing is fabricated. `OPENAI_API_KEY` and `GEMINI_API_KEY` are not used.

6. Run:

   ```bash
   npm run dev
   # or
   npm run build && npm run start
   ```

   Open `http://localhost:3000`, connect a Stellar wallet (browser extension via `@stellar/varial-sdk`), and sign in. On testnet, fund an owner account with XLM via Friendbot (`https://friendbot.stellar.org`) and get testnet USDC from `https://faucet.circle.com` (add the USDC trustline first).

## Environment variables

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

## AI Payment Assistant (OpenRouter)

The assistant calls OpenRouter's stateless Responses API (`POST {OPENROUTER_BASE_URL}/responses`) through a small provider boundary (`src/server/ai`), separate from invoice extraction and validation (`src/server/services/ai-service.ts`). Requests use `text.format` with `json_schema`, `provider.require_parameters: true` (so endpoints that would drop structured outputs or image input are never selected), and `input_file` PDFs with the free `cloudflare-ai` parser plugin (never the paid default `mistral-ocr`). The response's `model` field is returned to the UI so the actual model used is visible.

- **Reasoning is disabled by default.** Invoice extraction is a transcription task, and reasoning tokens count against `max_output_tokens` while adding 30–50 seconds of latency (live tests: ~5s with `reasoning: { enabled: false }` vs ~42–50s with default reasoning on a free reasoning model). Kendali sends `reasoning: { enabled: false }` and retries once without the field if a pinned model mandates reasoning (for example `z-ai/glm-5.3:free` rejects it with HTTP 400). `max_output_tokens` is 16,384 and the request timeout is 90 seconds, so a mandatory-reasoning model still has room to finish.
- **Free models only.** `openrouter/free` is the default and filters for models that support image understanding and structured outputs. Every request is validated with Zod; extra fields (for example `approved` or `override_policy`) are rejected, and any invalid or guessed Stellar address is discarded and flagged as uncertain.
- **Pinning a verified free model.** If `openrouter/free` cannot serve a request, Kendali returns an explicit `AI_MODEL_UNSUPPORTED` / `AI_MODEL_UNAVAILABLE` error (no silent paid fallback). Set `OPENROUTER_MODEL` to a free model verified against `GET /api/v1/models`:
  - `nvidia/nemotron-3.5-super-vl:free` — text + image + video input, `structured_outputs`, 1,000,000-token context (use for image/PDF-heavy invoices).
  - `z-ai/glm-5.3:free` — text input, `structured_outputs`, 1,048,576-token context, reasoning is mandatory.
  - `prime-intellect/intellect-4:free`, `liquid/lfm-3-1.7b:free` — text input, `structured_outputs`.
- **Free-tier limits.** `:free` models are limited to about 20 requests/minute and 50 requests/day (1,000/day after purchasing 10 credits). Rate limits return `429 AI_RATE_LIMITED` with `Retry-After` when provided; 401/402/403, overload, timeout, unsupported input, empty or invalid output, and network failures each return a distinct explicit error while technical details stay in server logs without keys or invoice contents. Upstream provider failures (for example `503 Provider returned error` from a free vision endpoint whose content-safety screening is down) surface as `503 AI_PROVIDER_UNAVAILABLE`; the upstream provider name and message are recorded in the server log only.
- **Trust boundary.** The AI only extracts fields. It never signs, submits, or authorizes a payment and cannot change policies. A proposal created from extraction still goes through the existing server-side policy evaluation and always starts as `PENDING_APPROVAL`.

## Contracts

- Treasury: `contracts/kendali-treasury` — policy storage and enforcement, owner `pay`/`withdraw`, agent `pay`, deposits, pause, allocation rules and execution, replay protection, and the permissionless TTL keepers (`extend_instance_ttl`, `renew_executed_refs`).
- Factory: `contracts/kendali-factory` — stores the admin and treasury WASM hash; `create_treasury(...)` deploys one treasury per owner and `get_treasury_for_owner(...)` looks it up.

```bash
npm run contract:test    # cargo test
npm run contract:build   # wasm32v1-none release build
```

Deployed testnet factory: `CBFOZZIGPOCFOLZLRBSMCC4Q6AVEEIWJP6NPN7YIHVY66AXCOWYDYCVL`. This deployment predates the TTL keeper entrypoints and `get_treasury_for_owner`; run `npm run chain:setup` to deploy the current contracts, then create a treasury with the new factory.

## Agent API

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

## Tests and checks

```bash
npm run typecheck
npm run lint
npm test
npm run contract:test
npm run build
```

## Limitations

- One asset per treasury (chosen at creation) and one treasury per owner.
- Allocations and policy changes are owner-triggered only; agents cannot allocate or modify policies.
- AI proposals always require owner approval. The AI provider call requires `OPENROUTER_API_KEY` (free models only); no key is included in this repository. Free model availability and rate limits vary; scanned image-only PDFs depend on the free `cloudflare-ai` parser quality.
- x402 and MPP are not integrated.
- Rate limiting is durable across restarts through SQLite, and SQLite targets a single-instance deployment (WAL mode is enabled at startup).
- Treasury contract state has a Soroban time-to-live. The Treasury page shows the remaining lifetime and renews it through the permissionless keeper entrypoints; a treasury that is never renewed can be archived by the network until restored.
- `chain:setup` targets testnet (Friendbot funding); mainnet requires a pre-funded deployer, an explicit `STELLAR_RPC_URL`, and your own factory deployment.
- USDC flows require a funded account with a USDC trustline; the testnet end-to-end run was performed with XLM.
