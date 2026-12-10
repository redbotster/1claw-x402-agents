/**
 * Make one real paid call against an agent, as a buyer would. Used for the end-to-end check:
 * x402 payment -> CDP verify -> data -> settle -> USDC lands in the agent's own wallet.
 *
 *   npm run buy -- --new-wallet                      # create a throwaway buyer key (saved, gitignored)
 *   npm run buy -- edgar-ledger                      # buy one edgar_company_snapshot call
 *   npm run buy -- edgar-ledger --tool edgar_search_filings --args '{"query":"10-K"}'
 *
 * Buyer key: BUYER_PRIVATE_KEY, or .1claw/secrets/buyer.key. Fund it with test USDC first
 * (Base Sepolia: https://faucet.circle.com). Never use a wallet holding real funds.
 */
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { wrapFetchWithPayment, x402Client, decodePaymentResponseHeader } from "@x402/fetch";
import { registerExactEvmScheme } from "@x402/evm/exact/client";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { loadDotEnv } from "../src/core/env.js";
import { STATE_DIR, readState } from "./lib/admin.js";
loadDotEnv();

const { values: a, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    "new-wallet": { type: "boolean", default: false },
    tool: { type: "string", default: "edgar_company_snapshot" },
    args: { type: "string", default: '{"ticker":"MSFT"}' },
    url: { type: "string" },
  },
});
const keyFile = join(STATE_DIR, "secrets", "buyer.key");

if (a["new-wallet"]) {
  if (existsSync(keyFile)) throw new Error(`${keyFile} already exists; delete it first to replace it`);
  writeFileSync(keyFile, generatePrivateKey() + "\n", { mode: 0o600 });
}
const pk = (process.env.BUYER_PRIVATE_KEY ?? (existsSync(keyFile) ? readFileSync(keyFile, "utf8").trim() : "")) as `0x${string}`;
if (!pk) throw new Error("No buyer key. Run `npm run buy -- --new-wallet` first.");
const account = privateKeyToAccount(pk);
console.log(`Buyer wallet: ${account.address}`);
if (a["new-wallet"]) {
  console.log("Fund it with test USDC (Base Sepolia) at https://faucet.circle.com, then run `npm run buy -- <agent>`.");
  process.exit(0);
}

const slug = positionals[0] ?? "edgar-ledger";
const base = a.url ?? readState()[slug]?.publicUrl ?? `https://${slug}.run.1claw.co`;
const client = new x402Client();
registerExactEvmScheme(client, { signer: account });
const paidFetch = wrapFetchWithPayment(fetch, client);

const t0 = Date.now();
const res = await paidFetch(`${base}/v1/tools/${a.tool}`, {
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: a.args,
});
const body = await res.text();
console.log(`HTTP ${res.status} in ${Date.now() - t0} ms`);
const receipt = res.headers.get("PAYMENT-RESPONSE");
if (receipt) console.log("Settlement:", JSON.stringify(decodePaymentResponseHeader(receipt)));
console.log(body.slice(0, 600));
if (!res.ok) process.exit(1);
