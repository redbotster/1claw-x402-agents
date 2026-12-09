/**
 * Entry point. Binds the port first, then initializes, so the platform's health check
 * can always reach us and a failed start is visible on GET /health instead of in locked logs.
 *
 * Fail-closed for money: until the payout wallet is verified, every route except /health
 * answers 503 and nothing can be bought.
 */
import { serve } from "@hono/node-server";
import type { Hono } from "hono";
import { loadAgent } from "./agents.js";
import { createAgentApp } from "./core/app.js";
import { loadDotEnv, loadEnv, publicUrl } from "./core/env.js";
import { withVaultSecrets } from "./core/oneclaw.js";
import { facilitatorName, Paywall } from "./core/payments.js";
import { pipeworx } from "./core/upstream.js";
import { resolvePayoutWallet } from "./core/wallet.js";

loadDotEnv();
const env0 = loadEnv();
const startedAt = new Date().toISOString();
let app: Hono | undefined;
let failure: string | undefined;

const boot = (status: number, body: Record<string, unknown>) =>
  new Response(JSON.stringify({ agent: env0.AGENT, node: process.version, startedAt, ...body }), {
    status,
    headers: { "Content-Type": "application/json", "Cache-Control": "no-store" },
  });

serve(
  {
    port: env0.PORT,
    fetch: (req: Request) => {
      if (app) return app.fetch(req);
      const health = new URL(req.url).pathname.replace(/\/+$/, "") in { "/health": 1, "/healthz": 1 };
      if (failure) return health ? boot(200, { ok: false, status: "failed", error: failure }) : boot(503, { error: "unavailable" });
      return health ? boot(200, { ok: false, status: "starting" }) : boot(503, { error: "starting" });
    },
  },
  () => console.log(JSON.stringify({ event: "listening", port: env0.PORT, node: process.version })),
);

try {
  const env = await withVaultSecrets(env0);
  const agent = loadAgent(env.AGENT);
  const baseUrl = publicUrl(env, agent.slug);
  const wallet = await resolvePayoutWallet(env);
  const paywall = await Paywall.create(env, agent, wallet, baseUrl);
  app = createAgentApp({ agent, baseUrl, paywall, upstream: pipeworx(env), wallet });
  console.log(
    JSON.stringify({
      event: "started",
      agent: agent.slug,
      url: baseUrl,
      port: env.PORT,
      network: env.X402_NETWORK,
      facilitator: facilitatorName(env),
      payTo: wallet.address,
      payToSource: wallet.source,
    }),
  );
} catch (e) {
  // Stay up so the error can be read on /health; nothing is sellable in this state.
  failure = e instanceof Error ? e.message : String(e);
  console.error(JSON.stringify({ event: "start_failed", error: failure }));
}
