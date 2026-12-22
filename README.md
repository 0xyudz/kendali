# Kendali

**Your Money. Your Rules. Your AI.** Policy-controlled treasury execution for AI agents on Stellar.

**Live demo (Stellar testnet):** <https://kendali-production.up.railway.app> — open the site and choose **Try demo wallet** to sign in with a browser-generated testnet wallet, no extension needed.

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

## How to run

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
   KENDALI_FACTORY_CONTRACT_ID="CDFYUGXA5COZLPCNFVPEKVK7OZGHHSCZ7MPAZ7KXK4IUGB56H7LTTSCL"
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

6. Start the demo:

   ```bash
   npm run dev
   ```

   Open `http://localhost:3000`, connect a Stellar wallet (browser extension via `@stellar/varial-sdk`), and sign in. On testnet, fund an owner account with XLM via Friendbot (`https://friendbot.stellar.org`) and get testnet USDC from `https://faucet.circle.com` (add the USDC trustline first).

   No wallet extension? Choose **Try demo wallet** on the sign-in panel: Kendali creates a testnet burner keypair in this browser, funds it from Friendbot through a rate-limited server route, and signs the same real testnet transactions. The secret stays in the browser's `localStorage` and the feature is hidden outside testnet.

   For a production build, run `npm run build && npm start`; `start` applies pending Prisma migrations before serving.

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

Current testnet factory: `CDFYUGXA5COZLPCNFVPEKVK7OZGHHSCZ7MPAZ7KXK4IUGB56H7LTTSCL` (admin `GAZKAS452N4PAGBCN75PAPWSGAPQAPBMZT5O2WQTZKR2UDAHNVHSHQJH`). It includes the TTL keeper entrypoints and `get_treasury_for_owner`.

The earlier deployment `CBFOZZIGPOCFOLZLRBSMCC4Q6AVEEIWJP6NPN7YIHVY66AXCOWYDYCVL` is kept for treasuries created before the upgrade; it lacks those entrypoints, so the app falls back to a read-only TTL extension for it. Run `npm run chain:setup` to deploy your own factory.

## Verified testnet activity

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

## Deploy

This repository's live testnet deployment runs on Railway at <https://kendali-production.up.railway.app>.

Kendali keeps its state in SQLite, so it needs a persistent filesystem. Serverless platforms without a disk (Vercel, Netlify) are not supported: the database would reset on every cold start. Railway or Render with a persistent disk works.

### Railway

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

### Render

Create a Web Service with build command `npm ci && npm run build`, start command `npm start`, a disk mounted at `/data` (paid instance), and the same variables. Leave `TRUST_PROXY` unset.

## Limitations

- One asset per treasury (chosen at creation) and one treasury per owner.
- Allocations and policy changes are owner-triggered only; agents cannot allocate or modify policies.
- AI proposals always require owner approval. The AI provider call requires `OPENROUTER_API_KEY` (free models only); no key is included in this repository. Free model availability and rate limits vary; scanned image-only PDFs depend on the free `cloudflare-ai` parser quality.
- x402 and MPP are not integrated.
- Rate limiting is durable across restarts through SQLite, and SQLite targets a single-instance deployment (WAL mode is enabled at startup).
- Treasury contract state has a Soroban time-to-live. The Treasury page shows the remaining lifetime and renews it through the permissionless keeper entrypoints; a treasury that is never renewed can be archived by the network until restored.
- `chain:setup` targets testnet (Friendbot funding); mainnet requires a pre-funded deployer, an explicit `STELLAR_RPC_URL`, and your own factory deployment.
- The demo wallet is a browser-generated testnet burner stored in `localStorage`; it is for demos only and never for real funds. Each browser gets its own account, so demo visitors never share keys or treasuries.
- USDC flows require a funded account with a USDC trustline; the verified testnet run covers both XLM and USDC treasuries (see [Verified testnet activity](#verified-testnet-activity)).

## License

MIT — see [LICENSE](LICENSE).
