import {
  decodePaymentSignatureHeader,
  encodePaymentRequiredHeader,
  encodePaymentResponseHeader,
} from "@x402/core/http";
import type { PaymentPayload } from "@x402/core/types";
import { Hono, type Context } from "hono";
import { cors } from "hono/cors";
import { agentCard, handleA2a, TaskStore } from "./a2a.js";
import { handleMcp } from "./mcp.js";
import { authInUse } from "./oneclaw.js";
import type { Paywall, PublicPricing } from "./payments.js";
import * as seo from "./seo.js";
import { ToolInputError, ToolRunner } from "./tools.js";
import type { AgentConfig } from "./types.js";
import type { Upstream } from "./upstream.js";
import type { PayoutWallet } from "./wallet.js";

export interface AgentAppDeps {
  agent: AgentConfig;
  baseUrl: string;
  paywall: Paywall;
  upstream: Upstream;
  wallet: PayoutWallet;
}

export function createAgentApp({ agent, baseUrl, paywall, upstream, wallet }: AgentAppDeps) {
  const app = new Hono();
  const runner = new ToolRunner(agent, upstream);
  const store = new TaskStore();

  app.use(
    "*",
    cors({
      origin: "*",
      allowHeaders: ["Content-Type", "PAYMENT-SIGNATURE", "X-PAYMENT", "Mcp-Session-Id", "Mcp-Protocol-Version"],
      exposeHeaders: ["PAYMENT-REQUIRED", "PAYMENT-RESPONSE"],
    }),
  );

  mountPublicRoutes(app, agent, baseUrl, paywall);
  app.get("/.well-known/x402", async (c) => c.json(await seo.x402Discovery(agent, paywall)));
  app.get("/.well-known/mcp/server-card.json", (c) => c.json(seo.mcpServerCard(agent, baseUrl, paywall)));
  app.get("/.well-known/mcp.json", (c) => c.json(seo.mcpServerCard(agent, baseUrl, paywall)));
  app.get("/health", (c) =>
    c.json({ ok: true, agent: agent.slug, payTo: paywall.payTo, payToSource: wallet.source, network: paywall.network, oneclawAuth: authInUse() }),
  );

  // ── Paid surfaces ───────────────────────────────────────────────────────
  app.post("/v1/tools/:name", async (c) => {
    const tool = runner.get(c.req.param("name")!);
    if (!tool) return c.json({ error: "unknown tool" }, 404);
    let args: Record<string, unknown>;
    try {
      args = runner.validate(tool, await c.req.json().catch(() => ({})));
    } catch (e) {
      if (e instanceof ToolInputError) return c.json({ error: e.message }, 400);
      throw e;
    }
    const outcome = await paywall.charge(tool, headerPayment(c), () => runner.run(tool, args));
    switch (outcome.status) {
      case "payment_required":
        return c.json(outcome.paymentRequired, 402, {
          "PAYMENT-REQUIRED": encodePaymentRequiredHeader(outcome.paymentRequired),
          "Cache-Control": "no-store",
        });
      case "tool_error":
        return c.json({ error: outcome.error.message, charged: false }, 502);
      case "paid":
        return c.json(outcome.result, 200, { "PAYMENT-RESPONSE": encodePaymentResponseHeader(outcome.settlement) });
    }
  });

  app.post("/mcp", async (c) => {
    const body = await c.req.json().catch(() => null);
    if (body === null) return c.json({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error" } }, 400);
    const res = await handleMcp(body, { runner, paywall, headerPayment: headerPayment(c) });
    return res.status === 202 ? c.body(null, 202) : c.json(res.body);
  });
  // Stateless server: no SSE stream, no sessions.
  app.get("/mcp", (c) => c.body(null, 405, { Allow: "POST" }));
  app.delete("/mcp", (c) => c.body(null, 405, { Allow: "POST" }));

  app.post("/a2a", async (c) => {
    const body = await c.req.json().catch(() => null);
    return c.json(await handleA2a(body, { runner, paywall, store }));
  });

  app.onError((err, c) => {
    console.error(JSON.stringify({ event: "error", agent: agent.slug, path: c.req.path, error: String(err) }));
    return c.json({ error: "internal error" }, 500);
  });

  return app;
}

function headerPayment(c: Context): PaymentPayload | undefined {
  const raw = c.req.header("PAYMENT-SIGNATURE") ?? c.req.header("X-PAYMENT");
  if (!raw) return undefined;
  try {
    return decodePaymentSignatureHeader(raw);
  } catch {
    return undefined;
  }
}

/**
 * Free pages and discovery documents. They need only the agent config and its pricing, so the
 * boot shim serves them while the vault, wallet check and facilitator are still being set up.
 */
export function mountPublicRoutes(app: Hono, agent: AgentConfig, baseUrl: string, pricing: PublicPricing) {
  // ── Human + crawler surfaces ────────────────────────────────────────────
  const html = (c: Context, body: string) =>
    c.html(body, 200, { "Cache-Control": "public, max-age=300, s-maxage=3600" });
  app.get("/", (c) => html(c, seo.landingPage(agent, baseUrl, pricing)));
  app.get("/tools/:name", (c) => {
    const tool = agent.tools.find((t) => t.name === c.req.param("name"));
    return tool ? html(c, seo.toolPage(agent, tool, baseUrl, pricing)) : c.notFound();
  });
  app.get("/llms.txt", (c) => c.text(seo.llmsTxt(agent, baseUrl, pricing)));
  app.get("/robots.txt", (c) => c.text(seo.robotsTxt(baseUrl)));
  app.get("/sitemap.xml", (c) => c.body(seo.sitemapXml(agent, baseUrl), 200, { "Content-Type": "application/xml" }));
  app.get("/icon.svg", (c) => c.body(seo.iconSvg(agent), 200, { "Content-Type": "image/svg+xml" }));
  app.get("/openapi.json", (c) => c.json(seo.openApi(agent, baseUrl, pricing)));

  // ── Discovery ───────────────────────────────────────────────────────────
  const card = () => agentCard(agent, baseUrl, pricing);
  app.get("/.well-known/agent-card.json", (c) => c.json(card()));
  app.get("/.well-known/agent.json", (c) => c.json(card()));
}

/** App served during startup: public pages only. Paid and live routes answer 503 + Retry-After. */
export function createStartingApp(agent: AgentConfig, baseUrl: string, pricing: PublicPricing) {
  const app = new Hono();
  app.use("*", cors({ origin: "*" }));
  mountPublicRoutes(app, agent, baseUrl, pricing);
  return app;
}
