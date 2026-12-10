import { decodePaymentRequiredHeader, encodePaymentSignatureHeader } from "@x402/core/http";
import { x402ResourceServer } from "@x402/core/server";
import type { PaymentPayload, PaymentRequirements } from "@x402/core/types";
import { ExactEvmScheme } from "@x402/evm/exact/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { loadAgent, listAgentSlugs } from "../src/agents.js";
import { createAgentApp, createStartingApp } from "../src/core/app.js";
import { loadEnv } from "../src/core/env.js";
import { Paywall } from "../src/core/payments.js";
import { parseAgentConfig } from "../src/core/types.js";
import { pipeworx, type Upstream } from "../src/core/upstream.js";
import { resolvePayoutWallet, WalletError } from "../src/core/wallet.js";

const WALLET = "0x1111111111111111111111111111111111111111" as const;
const OTHER = "0x2222222222222222222222222222222222222222" as const;
const NETWORK = "eip155:84532" as const;
const BASE = "https://edgar-ledger.run.1claw.co";

function fakeFacilitator() {
  return {
    verify: vi.fn(async () => ({ isValid: true, payer: OTHER })),
    settle: vi.fn(async () => ({ success: true, payer: OTHER, transaction: "0xabc", network: NETWORK })),
    getSupported: vi.fn(async () => ({
      kinds: [{ x402Version: 2, scheme: "exact", network: NETWORK }],
      extensions: [],
      signers: {},
    })),
  };
}

async function setup(upstreamImpl?: Upstream["call"]) {
  const agent = loadAgent("edgar-ledger");
  const facilitator = fakeFacilitator();
  const server = new x402ResourceServer(facilitator as any).register(NETWORK, new ExactEvmScheme());
  await server.initialize();
  const wallet = { address: WALLET, source: "1claw" as const };
  const paywall = new Paywall({ agent, wallet, network: NETWORK, baseUrl: BASE, server, log: () => {} });
  const upstream = { call: vi.fn(upstreamImpl ?? (async () => ({ cik: "320193", company_name: "Apple Inc." }))) };
  const app = createAgentApp({ agent, baseUrl: BASE, paywall, upstream, wallet });
  return { app, agent, facilitator, upstream, paywall };
}

const post = (app: any, path: string, body: unknown, headers: Record<string, string> = {}) =>
  app.request(path, { method: "POST", headers: { "Content-Type": "application/json", ...headers }, body: JSON.stringify(body) });

function payFor(req: PaymentRequirements): PaymentPayload {
  return { x402Version: 2, accepted: req, payload: { signature: "0xsig", authorization: {} } };
}

describe("agent configs", () => {
  it("every agent in ./agents parses and has no restricted tools", () => {
    for (const slug of listAgentSlugs()) expect(() => loadAgent(slug)).not.toThrow();
  });
  it("refuses licence-restricted tools", () => {
    const cfg = structuredClone(loadAgent("edgar-ledger")) as any;
    cfg.tools[0].license.redistribution = "restricted";
    expect(() => parseAgentConfig(cfg)).toThrow(/cannot be resold/);
  });
});

describe("Pipeworx paid-only upstream", () => {
  it("refuses to start without a Pipeworx key", () => {
    expect(() => pipeworx(loadEnv({}))).toThrow(/PIPEWORX_API_KEY is required/);
  });
  it("sends the key and refuses anonymous-tier responses", async () => {
    const seen: Array<Record<string, string>> = [];
    const fake = (tier: string) =>
      (async (_u: string, init: RequestInit) => {
        seen.push(init.headers as Record<string, string>);
        return new Response("{}", { status: 200, headers: { "x-ratelimit-tier": tier } });
      }) as unknown as typeof fetch;
    await expect(pipeworx(loadEnv({ PIPEWORX_API_KEY: "k" }), fake("byo")).call("t", {})).resolves.toEqual({});
    expect(seen[0]!["X-API-Key"]).toBe("k");
    await expect(pipeworx(loadEnv({ PIPEWORX_API_KEY: "k" }), fake("anonymous")).call("t", {})).rejects.toThrow(/anonymous tier/);
  });
});

describe("starting app", () => {
  it("serves free pages before payments are ready, never paid routes", async () => {
    const agent = loadAgent("edgar-ledger");
    const app = createStartingApp(agent, "https://x.test", { network: "eip155:84532", payTo: "0x234685e642A965888682d22D11B669c4aE2C3503" });
    expect((await app.request("/")).status).toBe(200);
    expect((await app.request("/.well-known/agent-card.json")).status).toBe(200);
    expect((await app.request("/v1/tools/edgar_company_snapshot", { method: "POST" })).status).toBe(404);
    expect((await app.request("/mcp", { method: "POST" })).status).toBe(404);
  });
});

describe("port", () => {
  it("listens on the sidecar's target port inside a 1Claw runtime, not PORT", () => {
    expect(loadEnv({ PORT: "8080", ONECLAW_SIDECAR_ENABLED: "1" }).PORT).toBe(8000);
    expect(loadEnv({ PORT: "8080", USER_PORT: "8001" }).PORT).toBe(8001);
    expect(loadEnv({ PORT: "3000" }).PORT).toBe(3000);
  });
});

describe("payout wallet", () => {
  const env = (o: Record<string, string>) => loadEnv({ ...o });
  const keys = (list: object[]) =>
    vi.fn(async () => new Response(JSON.stringify({ keys: list }), { status: 200 })) as unknown as typeof fetch;
  const key = (address: string, extra = {}) => ({ id: "k1", chain: "ethereum", is_active: true, address, ...extra });
  const oneClaw = { ONECLAW_AGENT_ID: "a1", ONECLAW_AGENT_TOKEN: "t" };

  it("uses the agent's 1Claw wallet", async () => {
    const w = await resolvePayoutWallet(env(oneClaw), keys([key(WALLET.toLowerCase())]));
    expect(w).toMatchObject({ address: WALLET, source: "1claw", agentId: "a1" });
  });
  it("refuses to start when PAY_TO disagrees with the 1Claw wallet", async () => {
    await expect(resolvePayoutWallet(env({ ...oneClaw, PAY_TO: OTHER }), keys([key(WALLET)]))).rejects.toThrow(/does not match/);
  });
  it("refuses an ambiguous wallet (two active keys)", async () => {
    await expect(resolvePayoutWallet(env(oneClaw), keys([key(WALLET), key(OTHER, { id: "k2" })]))).rejects.toThrow(WalletError);
  });
  it("refuses an unverified PAY_TO unless explicitly allowed for dev", async () => {
    await expect(resolvePayoutWallet(env({ PAY_TO: WALLET }))).rejects.toThrow(/cannot be checked/);
    const w = await resolvePayoutWallet(env({ PAY_TO: WALLET, ALLOW_UNVERIFIED_PAY_TO: "true" }));
    expect(w.source).toBe("env");
  });
  it("refuses to start with no wallet at all", async () => {
    await expect(resolvePayoutWallet(env({}))).rejects.toThrow(/No payout wallet/);
  });
});

describe("free discovery surfaces", () => {
  let ctx: Awaited<ReturnType<typeof setup>>;
  beforeEach(async () => (ctx = await setup()));

  it("landing page is crawlable HTML with JSON-LD and FAQ", async () => {
    const html = await (await ctx.app.request("/")).text();
    expect(html).toContain("<h1>Edgar Ledger</h1>");
    expect(html).toContain('"@type":"FAQPage"');
    expect(html).toContain('"@type":"WebAPI"');
    expect(html).toContain(`rel="canonical" href="${BASE}/"`);
  });
  it("A2A card advertises skills, the x402 extension and this agent's wallet", async () => {
    const card = await (await ctx.app.request("/.well-known/agent-card.json")).json();
    expect(card.url).toBe(`${BASE}/a2a`);
    expect(card.skills.map((s: any) => s.id)).toContain("edgar_company_snapshot");
    expect(card.capabilities.extensions[0].params.payTo).toBe(WALLET);
  });
  it("x402 discovery pays only this agent's wallet", async () => {
    const x = await (await ctx.app.request("/.well-known/x402")).json();
    const payTos = x.resources.flatMap((r: any) => r.accepts.map((q: any) => q.payTo));
    expect(new Set(payTos)).toEqual(new Set([WALLET]));
  });
  it("llms.txt, robots.txt, sitemap.xml and tool pages exist", async () => {
    expect(await (await ctx.app.request("/llms.txt")).text()).toContain("## Tools");
    expect(await (await ctx.app.request("/robots.txt")).text()).toContain("Sitemap:");
    expect(await (await ctx.app.request("/sitemap.xml")).text()).toContain("/tools/edgar_company_snapshot");
    expect((await ctx.app.request("/tools/edgar_company_snapshot")).status).toBe(200);
  });
  it("MCP initialize and tools/list are free", async () => {
    const init = await (await post(ctx.app, "/mcp", { jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18" } })).json();
    expect(init.result.serverInfo.name).toBe("edgar-ledger");
    const list = await (await post(ctx.app, "/mcp", { jsonrpc: "2.0", id: 2, method: "tools/list" })).json();
    expect(list.result.tools.length).toBe(ctx.agent.tools.length);
    expect(ctx.upstream.call).not.toHaveBeenCalled();
  });
});

describe("paid calls", () => {
  const args = { ticker_or_cik: "AAPL" };

  it("REST: 402 without payment, never touches upstream", async () => {
    const { app, upstream } = await setup();
    const res = await post(app, "/v1/tools/edgar_company_snapshot", args);
    expect(res.status).toBe(402);
    const pr = decodePaymentRequiredHeader(res.headers.get("PAYMENT-REQUIRED")!);
    expect(pr.accepts[0]!.payTo).toBe(WALLET);
    expect(pr.accepts[0]!.amount).toBe("15000"); // $0.015 in USDC atomic units
    expect(upstream.call).not.toHaveBeenCalled();
  });

  it("REST: valid payment → verify, run, settle to this agent's wallet, return data", async () => {
    const { app, paywall, facilitator, upstream } = await setup();
    const [req] = await paywall.requirementsFor(paywall["opts"].agent.tools[0]!);
    const res = await post(app, "/v1/tools/edgar_company_snapshot", args, { "PAYMENT-SIGNATURE": encodePaymentSignatureHeader(payFor(req!)) });
    expect(res.status).toBe(200);
    expect(res.headers.get("PAYMENT-RESPONSE")).toBeTruthy();
    expect((await res.json()).data.cik).toBe("320193");
    expect(upstream.call).toHaveBeenCalledWith("edgar_company_snapshot", args);
    expect(facilitator.settle).toHaveBeenCalledOnce();
    expect((facilitator.settle.mock.calls[0] as any[])[1].payTo).toBe(WALLET);
  });

  it("rejects a payment addressed to a different wallet without verifying it", async () => {
    const { app, paywall, facilitator, upstream } = await setup();
    const [req] = await paywall.requirementsFor(paywall["opts"].agent.tools[0]!);
    const res = await post(app, "/v1/tools/edgar_company_snapshot", args, {
      "PAYMENT-SIGNATURE": encodePaymentSignatureHeader(payFor({ ...req!, payTo: OTHER })),
    });
    expect(res.status).toBe(402);
    expect(facilitator.verify).not.toHaveBeenCalled();
    expect(upstream.call).not.toHaveBeenCalled();
  });

  it("upstream failure → payment is not settled (buyer not charged)", async () => {
    const { app, paywall, facilitator } = await setup(async () => {
      throw new Error("boom");
    });
    const [req] = await paywall.requirementsFor(paywall["opts"].agent.tools[0]!);
    const res = await post(app, "/v1/tools/edgar_company_snapshot", args, { "PAYMENT-SIGNATURE": encodePaymentSignatureHeader(payFor(req!)) });
    expect(res.status).toBe(502);
    expect(facilitator.verify).toHaveBeenCalledOnce();
    expect(facilitator.settle).not.toHaveBeenCalled();
  });

  it("bad input → 400 before any payment work", async () => {
    const { app, facilitator } = await setup();
    const res = await post(app, "/v1/tools/edgar_search_filings", {});
    expect(res.status).toBe(400);
    expect(facilitator.verify).not.toHaveBeenCalled();
  });

  it("MCP: x402/error then paid retry via _meta", async () => {
    const { app, paywall, facilitator } = await setup();
    const call = (meta?: object) =>
      post(app, "/mcp", { jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "edgar_company_snapshot", arguments: args, ...(meta ? { _meta: meta } : {}) } });
    const first = (await (await call()).json()).result;
    expect(first.isError).toBe(true);
    expect(first._meta["x402/error"].accepts[0].payTo).toBe(WALLET);
    const [req] = await paywall.requirementsFor(paywall["opts"].agent.tools[0]!);
    const second = (await (await call({ "x402/payment": payFor(req!) })).json()).result;
    expect(second.isError).toBeUndefined();
    expect(second._meta["x402/payment-response"].transaction).toBe("0xabc");
    expect(facilitator.settle).toHaveBeenCalledOnce();
  });

  it("A2A: input-required with payment terms, then completed after payment", async () => {
    const { app, paywall } = await setup();
    const msg = (extra: object) => ({
      jsonrpc: "2.0",
      id: 4,
      method: "message/send",
      params: { message: { kind: "message", role: "user", messageId: "m1", parts: [{ kind: "data", data: { skill: "edgar_company_snapshot", input: args } }], ...extra } },
    });
    const t1 = (await (await post(app, "/a2a", msg({}))).json()).result;
    expect(t1.status.state).toBe("input-required");
    expect(t1.metadata["x402.payment.required"].accepts[0].payTo).toBe(WALLET);
    const [req] = await paywall.requirementsFor(paywall["opts"].agent.tools[0]!);
    const t2 = (
      await (
        await post(app, "/a2a", {
          jsonrpc: "2.0",
          id: 5,
          method: "message/send",
          params: { message: { kind: "message", role: "user", messageId: "m2", taskId: t1.id, parts: [{ kind: "text", text: "paying" }], metadata: { "x402.payment.payload": payFor(req!) } } },
        })
      ).json()
    ).result;
    expect(t2.id).toBe(t1.id);
    expect(t2.status.state).toBe("completed");
    expect(t2.metadata["x402.payment.status"]).toBe("payment-completed");
    expect(t2.artifacts[0].parts[0].data.data.cik).toBe("320193");
  });
});
