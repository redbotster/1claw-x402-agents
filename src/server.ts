/**
 * Entry point. Binds the port first, then initializes, so the platform's health check
 * can always reach us and a failed start is visible on GET /health instead of in locked logs.
 *
 * Fast first paint: the free pages and discovery documents only need agent.json, so they are
 * served at once while the vault, wallet check and facilitator are set up (~25 s on a cold start).
 *
 * Fail-closed for money: until the payout wallet is verified, paid and live routes answer 503
 * with Retry-After and nothing can be bought. If startup fails, the free pages are withdrawn too.
 */
import { serve } from "@hono/node-server";
import type { Hono } from "hono";
import { loadAgent } from "./agents.js";
import { createAgentApp, createStartingApp } from "./core/app.js";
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
const starting = startingApp();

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
      if (health) return boot(200, { ok: false, status: "starting" });
      return starting ? Promise.resolve(starting.fetch(req)).then((res: Response) => (res.status === 404 ? retryLater() : res)) : retryLater();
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

function retryLater() {
  const res = boot(503, { error: "starting", retryAfterSeconds: 15 });
  res.headers.set("Retry-After", "15");
  return res;
}

/** Public pages from agent.json alone. Shows the configured PAY_TO, which startup then verifies. */
function startingApp(): Hono | undefined {
  try {
    if (!env0.PAY_TO) return undefined;
    const agent = loadAgent(env0.AGENT);
    return createStartingApp(agent, publicUrl(env0, agent.slug), {
      network: env0.X402_NETWORK,
      payTo: env0.PAY_TO as `0x${string}`,
    });
  } catch {
    return undefined;
  }
}
