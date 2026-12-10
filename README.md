# 1Claw x402 Data Agents

Paid data agents for the [1Claw agent directory](https://1claw.co/directory). Each agent sells live data from one upstream source, delivered via [Pipeworx Data](https://pipeworx.io), one call at a time, paid in USDC with [x402](https://x402.org). No accounts, API keys or subscriptions for the buyer.

This repo is the template plus the first agent, **Edgar Ledger** (SEC EDGAR filings, financials, insider trades and 13F holdings). New agents are added as a single JSON file.

```
buyer agent ──MCP / A2A / HTTP──▶  Edgar Ledger  ──▶  Pipeworx Data  ──▶  SEC EDGAR
     │                                 │
     └── signs a USDC payment ─────────┴──▶ Coinbase CDP facilitator ──▶ agent's own wallet ──sweep──▶ 1claw.eth
```

## Contents

- [What each agent gets](#what-each-agent-gets)
- [Quick start](#quick-start)
- [How payments work](#how-payments-work)
- [Deploying to 1Claw](#deploying-to-1claw)
- [Creating a new agent](#creating-a-new-agent)
- [Endpoints](#endpoints)
- [Configuration](#configuration)
- [Project layout](#project-layout)
- [Status and open items](#status-and-open-items)

## What each agent gets

| | |
|---|---|
| **Three interfaces** | MCP server (`/mcp`), A2A agent (`/a2a` + `/.well-known/agent-card.json`), and plain HTTP (`POST /v1/tools/{tool}`) |
| **x402 payments** | USDC on Base, verified and settled by the Coinbase CDP facilitator. Listing tools is free. Calls are paid. |
| **Its own wallet** | A dedicated key held in 1Claw's HSM. Revenue lands there directly, then gets swept to the treasury. |
| **Directory listing** | Registered on 1Claw as public and discoverable, with tags and a long description |
| **SEO / AEO** | Server-rendered landing and per-tool pages, JSON-LD (`WebAPI`, `Offer`, `FAQPage`, `BreadcrumbList`), `llms.txt`, `sitemap.xml`, `robots.txt`, OpenAPI, MCP server card, x402 discovery |
| **Hosting** | A 1Claw Cloud Runtime at `https://{slug}.run.1claw.co`, built straight from this repo |

One codebase serves every agent. The `AGENT` environment variable picks which folder in `agents/` a process runs.

## Quick start

Requires Node 22+.

```bash
git clone https://github.com/redbotster/1claw-x402-agents.git
cd 1claw-x402-agents
npm install
npm test            # offline test suite: fake facilitator and fake upstream

cp .env.example .env
# Local dev with a throwaway payout address (skips the 1Claw wallet check):
PAY_TO=0xYourTestWallet ALLOW_UNVERIFIED_PAY_TO=true npm run dev
open http://localhost:8000
```

Try a paid endpoint. Without payment you get HTTP 402 and the price:

```bash
curl -i -X POST localhost:8000/v1/tools/edgar_company_snapshot \
  -H 'Content-Type: application/json' -d '{"ticker_or_cik":"AAPL"}'
```

Any x402 client (for example `@x402/fetch`) handles the 402, signs the payment and retries automatically.

## How payments work

### The flow for one call

1. The buyer calls a tool without paying and gets the payment terms: price, network, USDC contract and `payTo` (the agent's wallet).
2. The buyer signs a USDC transfer authorization (EIP-3009) and retries.
3. The agent asks the CDP facilitator to **verify** the signature, amount, balance and recipient.
4. The agent **runs the tool** against the upstream source.
5. If the upstream call failed, the agent stops. Nothing settles and the buyer keeps their money.
6. Otherwise the agent asks the facilitator to **settle**. USDC moves on-chain from the buyer straight to the agent's wallet.
7. Only then does the data go back, with the settlement receipt attached.

The money never passes through this server.

### One wallet per agent, collected at 1claw.eth

Every agent is paid into its own wallet. That keeps revenue per agent clean and means one compromised or misconfigured agent can't touch another's funds. Revenue is then collected at the treasury, **`1claw.eth`** (`0x3BB765B970B7Ca503dc26573f9E07cA1E88A218D`).

| Safeguard | Where |
|---|---|
| `npm run register` creates a dedicated EVM key for each 1Claw agent. The private key never leaves 1Claw's HSM. | `scripts/register.ts` |
| Registration refuses to reuse a wallet or 1Claw agent across two slugs. | `scripts/register.ts` |
| At boot, the server reads its own key from 1Claw and compares it with `PAY_TO`. If they differ, or the agent has zero or several keys, **the server refuses to start.** | `src/core/wallet.ts` |
| Every payment requirement is checked against the agent's wallet. A payment signed to any other address is rejected before it reaches the facilitator. | `src/core/payments.ts` |
| `npm run wallets` checks that 1Claw, the state file, the live `/.well-known/x402` and the live `/health` all agree, and that no wallet is shared. It prints balances and exits non-zero on any problem, so it can run in CI. | `scripts/wallets.ts` |
| `npm run sweep` moves each agent's USDC to the treasury. 1Claw signs with the agent's key. | `scripts/sweep.ts` |
| Withdrawal guardrails (`tx_allowed_chains`, `tx_to_allowlist`) limit where an agent wallet can send funds. | 1Claw dashboard |

Every settlement is logged as one JSON line:

```json
{"event":"x402.settled","agent":"edgar-ledger","tool":"edgar_company_snapshot","payTo":"0x2346…","payer":"0x…","amount":"15000","tx":"0x…"}
```

## Deploying to 1Claw

You need a personal 1Claw API key (`ONECLAW_API_KEY`), Coinbase CDP API keys, and optionally a Pipeworx key. Put them in `.env`; it is gitignored.

```bash
# 1. Create the agent, its wallet, and a hidden directory entry
npm run register -- edgar-ledger --private

# 2. Put CDP + Pipeworx keys in a 1Claw vault and let the agent read them
npm run vault

# 3. Create and start the Cloud Runtime from this repo
#    (add --keep-warm for always-on; 1Claw then needs preset medium or larger)
npm run register -- edgar-ledger --private \
  --source-repo https://github.com/redbotster/1claw-x402-agents --network eip155:84532
#    A new {slug}.run.1claw.co subdomain needs 15 to 60 minutes for its TLS certificate.

# 4. Check it is live and paid into the right wallet, then list it publicly
npm run wallets
npm run register -- edgar-ledger
```

`register` is idempotent and saves progress after each step. It does the following:

| Step | 1Claw API |
|---|---|
| Create the agent (once). Its API key is shown once and saved to `.1claw/secrets/<slug>.env`, which is gitignored. | `POST /v1/agents` |
| Create the agent's wallet | `POST /v1/agents/{id}/signing-keys` with `{"chain":"ethereum"}` (the same key is used on Base) |
| Try to set guardrails. 1Claw requires a human re-auth here, so the script prints the values to set in the dashboard. | `PATCH /v1/agents/{id}` |
| Listing: public and discoverable, or hidden with `--private` | `PATCH /v1/agents/{id}/discovery` |
| Runtime: Node template, clones this repo, runs the committed bundle `node dist/server.mjs`, `inbound_auth: "public"` (x402 is the auth), then starts it | `POST /v1/runtimes` + `/start` |

The runtime gets only non-secret settings in `env_public`: `AGENT`, `PAY_TO`, `ONECLAW_VAULT_ID`, `X402_NETWORK`, `PUBLIC_URL`. 1Claw injects `ONECLAW_AGENT_ID`, `ONECLAW_AGENT_TOKEN` and `PORT` itself. Secrets are read at boot from the vault, using that agent token.

**Why a committed bundle.** A runtime must listen on port 8000 within 1Claw's startup timeout. Running `npm ci` and a TypeScript build at start takes too long, and the runtime fails with "container failed to start and listen on the port". So `npm run bundle` builds `dist/server.mjs`, a single file with every dependency inlined. It is committed, and the runtime just runs it. CI fails if the committed bundle is stale. **After changing code, run `npm run bundle` and commit `dist/server.mjs`.**

`.1claw/state.json` and `.1claw/vault.json` hold ids and public addresses only. They are committed on purpose, because the wallet audit uses them.

## Creating a new agent

```bash
npm run new-agent -- --slug court-sentinel --name "Court Sentinel" --pack court-listener \
  --tools search_opinions,lookup_citation,find_case \
  --source-name "CourtListener" --source-url https://www.courtlistener.com
```

The scaffolder reads each tool's live schema, description and upstream cost from the Pipeworx gateway and writes `agents/<slug>/agent.json`. It prices each tool at `max($0.01, upstream cost × 3)`; change this with `--markup` and `--min-price`. It **skips any tool whose licence forbids resale**. FRED, for example, is marked non-commercial.

Then:

1. Edit the copy in `agent.json`: `tagline`, `about`, `faq`, `tags` (max 10), `keywords`. Write the FAQ as the questions buyers actually type. Answer engines quote these verbatim.
2. Preview with `AGENT=<slug> npm run dev`.
3. Deploy with the steps above.

Give each agent a name that is unique and tied to its source. Ideas for the next agents:

| Agent | Packs | Source |
|---|---|---|
| **Edgar Ledger** (live) | `edgar` | SEC EDGAR |
| Court Sentinel | `court-listener` | CourtListener |
| Patent Lantern | `patents`, `uspto-ptab` | USPTO |
| Label Watch | `openfda`, `fda-devices` | openFDA |
| Contract Compass | `usaspending`, `samgov` | USAspending, SAM.gov |
| Trial Scout | `clinicaltrials` | ClinicalTrials.gov |

## Data terms (Pipeworx permission)

Pipeworx has given non-exclusive, revocable permission to resell its data through these agents, on five conditions. The code enforces each one where it can.

| Condition | How it is met |
|---|---|
| 1. Every upstream call is paid (x402 or our key), never the anonymous tier | `src/core/upstream.ts`: no `PIPEWORX_API_KEY`, no start. A response served on the anonymous tier is refused, and the buyer is not charged. |
| 2. Only sources licensed for commercial use | `new-agent` skips restricted tools, and the server refuses to load any tool marked `restricted` |
| 3. Brand as Pipeworx.io / Pipeworx Data. Credit the source, and say the data comes via Pipeworx | Every page, `llms.txt`, MCP instructions and API response credits the original source "via Pipeworx Data" |
| 4. Pull an agent if asked | `npm run pull -- <slug>` hides the listing and stops the runtime |
| 5. Share call volume per agent monthly | `npm run usage -- --month YYYY-MM` counts paid calls per agent from on-chain settlements. Add `--csv` for a file. |

New sources stay subject to condition 2. Check each source's licence before adding an agent for it.

## Endpoints

| Path | Purpose |
|---|---|
| `GET /` and `GET /tools/{tool}` | Human and crawler pages with JSON-LD |
| `GET /llms.txt`, `/robots.txt`, `/sitemap.xml`, `/openapi.json`, `/icon.svg` | Search and answer-engine surfaces |
| `GET /.well-known/agent-card.json` (alias `/agent.json`) | A2A v0.3 agent card, declaring the a2a-x402 extension |
| `GET /.well-known/mcp/server-card.json` (alias `/mcp.json`) | MCP server card |
| `GET /.well-known/x402` | x402 discovery: every resource, its price and `payTo` |
| `GET /health` | `payTo`, where it was verified (`1claw` or `env`), network |
| `POST /mcp` | MCP Streamable HTTP, stateless. `tools/call` takes payment in `params._meta["x402/payment"]` and returns the receipt in `_meta["x402/payment-response"]`. |
| `POST /a2a` | A2A JSON-RPC `message/send`. Send a data part `{"skill": "...", "input": {...}}`. Payment goes in `metadata["x402.payment.payload"]`. |
| `POST /v1/tools/{tool}` | Standard x402 over HTTP: `PAYMENT-REQUIRED`, `PAYMENT-SIGNATURE` and `PAYMENT-RESPONSE` headers |

## Configuration

See [`.env.example`](.env.example). The main variables:

| Variable | Meaning |
|---|---|
| `AGENT` | Which `agents/<slug>` to serve |
| `X402_NETWORK` | `eip155:84532` (Base Sepolia, default) or `eip155:8453` (Base mainnet) |
| `CDP_API_KEY_ID`, `CDP_API_KEY_SECRET` | Coinbase CDP facilitator. `COINBASE_API_KEY_ID` and `COINBASE_API_KEY_SECRET` also work. Required on mainnet. |
| `ONECLAW_AGENT_ID` + `ONECLAW_AGENT_TOKEN` or `ONECLAW_AGENT_API_KEY` | Agent identity, used to verify the payout wallet and read the vault |
| `ONECLAW_VAULT_ID` | Vault holding `x402/cdp-api-key-id`, `x402/cdp-api-key-secret` and `pipeworx/api-key` |
| `PAY_TO` | Expected payout address. It must match the agent's 1Claw wallet. |
| `PIPEWORX_API_KEY` | Upstream key (raises rate limits) |
| `ONECLAW_API_KEY` | Personal key for the ops scripts (`register`, `vault`, `wallets`) |

## Project layout

```
agents/
  _template/agent.json     copy-me example config
  edgar-ledger/agent.json  first live agent
src/
  server.ts                entry: load env + vault secrets, verify wallet, serve
  core/
    wallet.ts              payout wallet resolution, fail-closed
    payments.ts            x402 verify → run → settle (CDP facilitator)
    mcp.ts  a2a.ts         protocol handlers
    seo.ts                 pages, JSON-LD, llms.txt, sitemap, discovery docs
    tools.ts upstream.ts   tool runner + Pipeworx client (paid calls only)
    oneclaw.ts             agent token + vault secrets
    types.ts               agent config schema (zod) + licence guard
scripts/
  new-agent.ts register.ts vault.ts wallets.ts sweep.ts pull.ts usage.ts bundle.mjs
test/agent.test.ts         offline tests, including the money paths
```

## Status and open items

**Verified (December 2026)**
- **Live on a 1Claw Cloud Runtime** at https://edgar-ledger.run.1claw.co (Base Sepolia). Every page, discovery doc, MCP, A2A and the HTTP 402 flow answer, and `npm run wallets` passes against the live agent.
- 19 offline tests pass. They cover wallet mismatch refusal, payments to the wrong address, no charge on upstream failure, and the MCP and A2A payment flows.
- The CDP facilitator initializes with real keys. Unpaid calls return correct Base Sepolia USDC terms.
- A real upstream call works. An unknown ticker is not billed.
- Edgar Ledger exists on 1Claw with its own wallet. At boot it verified that wallet against 1Claw. It loaded its CDP and Pipeworx keys from the vault. It refused to start with a wrong `PAY_TO`.
- `1claw.eth` resolves to the treasury address.

**Open items**
- **End-to-end testnet purchase.** No real payment has been settled yet. Next step: fund a throwaway buyer with Base Sepolia USDC and buy one call against the live agent.
- **Guardrails.** They must be set in the 1Claw dashboard. Still to confirm: whether `tx_to_allowlist` checks the recipient of an ERC-20 transfer or only the contract address, and whether `"base"` is accepted in `tx_allowed_chains`.
- **Sweep.** `gasless: true` assumes 1Claw sponsors gas, because agent wallets hold no ETH. This has not been run yet.
- **Runtime gotchas we hit (handled in code):** inside a runtime, `PORT` is the sidecar's port (8080) and the app must listen on 8000; installing at start exceeds the startup timeout (hence the committed bundle); the injected `ONECLAW_AGENT_TOKEN` is only accepted with an `X-1Claw-Runtime-Id` header.
- **Directory card URLs.** Confirm that the card's `a2a_url` and `mcp_url` come from the runtime URL. The API has no setter for them.
- **Scaling.** The A2A pending-payment store is in memory. Run one instance per agent, or move it to Redis.

## License

MIT
