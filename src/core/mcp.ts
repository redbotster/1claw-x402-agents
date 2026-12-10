/**
 * Stateless MCP server (Streamable HTTP transport, JSON responses) at POST /mcp.
 *
 * Payment follows the x402 MCP transport convention:
 *   - tools/call without payment → result.isError = true, structuredContent = PaymentRequired,
 *     and _meta["x402/error"] = PaymentRequired
 *   - client retries with params._meta["x402/payment"] = PaymentPayload
 *     (a PAYMENT-SIGNATURE HTTP header is also accepted)
 *   - success → result._meta["x402/payment-response"] = SettleResponse
 */
import type { PaymentPayload } from "@x402/core/types";
import type { Paywall } from "./payments.js";
import { DATA_PROVIDER } from "./types.js";
import { ToolInputError, type ToolRunner } from "./tools.js";

const SUPPORTED_PROTOCOL_VERSIONS = ["2025-11-25", "2025-06-18", "2025-03-26", "2024-11-05"];

type JsonRpcRequest = { jsonrpc: "2.0"; id?: string | number | null; method: string; params?: Record<string, any> };

export interface McpContext {
  runner: ToolRunner;
  paywall: Paywall;
  headerPayment?: PaymentPayload;
}

export async function handleMcp(body: unknown, ctx: McpContext): Promise<{ status: number; body?: unknown }> {
  if (Array.isArray(body)) {
    const out = (await Promise.all(body.map((m) => handleOne(m, ctx)))).filter((r) => r !== undefined);
    return out.length ? { status: 200, body: out } : { status: 202 };
  }
  const res = await handleOne(body, ctx);
  return res === undefined ? { status: 202 } : { status: 200, body: res };
}

async function handleOne(msg: unknown, ctx: McpContext): Promise<unknown | undefined> {
  const req = msg as JsonRpcRequest;
  if (!req || req.jsonrpc !== "2.0" || typeof req.method !== "string") {
    return rpcError(null, -32600, "Invalid Request");
  }
  const isNotification = req.id === undefined;
  const { agent } = ctx.runner;

  switch (req.method) {
    case "initialize": {
      const requested = req.params?.protocolVersion;
      return rpcResult(req.id, {
        protocolVersion: SUPPORTED_PROTOCOL_VERSIONS.includes(requested) ? requested : SUPPORTED_PROTOCOL_VERSIONS[0],
        capabilities: { tools: { listChanged: false } },
        serverInfo: { name: agent.slug, title: agent.name, version: agent.version },
        instructions:
          `${agent.name}: ${agent.description} Each tools/call costs the listed USDC price via x402 ` +
          `(network ${ctx.paywall.network}). Data source: ${agent.upstream.attribution} Data comes via ${DATA_PROVIDER.name} (${DATA_PROVIDER.url}).`,
      });
    }
    case "notifications/initialized":
    case "notifications/cancelled":
      return undefined;
    case "ping":
      return rpcResult(req.id, {});
    case "tools/list":
      return rpcResult(req.id, {
        tools: agent.tools.map((t) => ({
          name: t.name,
          title: t.title,
          description: `${t.description}\n\nPrice: ${t.price} USDC per call (x402).`,
          inputSchema: t.inputSchema,
          annotations: { readOnlyHint: true, openWorldHint: true, destructiveHint: false, idempotentHint: true },
          _meta: { "x402/price": t.price, "x402/network": ctx.paywall.network, "x402/payTo": ctx.paywall.payTo },
        })),
      });
    case "tools/call":
      return rpcResult(req.id, await callTool(req.params ?? {}, ctx));
    default:
      return isNotification ? undefined : rpcError(req.id, -32601, `Method not found: ${req.method}`);
  }
}

async function callTool(params: Record<string, any>, ctx: McpContext) {
  const tool = ctx.runner.get(params.name);
  if (!tool) return toolError(`Unknown tool: ${params.name}`);

  let args: Record<string, unknown>;
  try {
    args = ctx.runner.validate(tool, params.arguments);
  } catch (e) {
    if (e instanceof ToolInputError) return toolError(e.message);
    throw e;
  }

  const payload = (params._meta?.["x402/payment"] as PaymentPayload | undefined) ?? ctx.headerPayment;
  const outcome = await ctx.paywall.charge(tool, payload, () => ctx.runner.run(tool, args));

  switch (outcome.status) {
    case "payment_required":
      return {
        isError: true,
        content: [{ type: "text", text: JSON.stringify(outcome.paymentRequired) }],
        structuredContent: outcome.paymentRequired,
        _meta: { "x402/error": outcome.paymentRequired },
      };
    case "tool_error":
      return toolError(`${outcome.error.message} (you were not charged)`);
    case "paid":
      return {
        content: [{ type: "text", text: JSON.stringify(outcome.result) }],
        structuredContent: outcome.result,
        _meta: { "x402/payment-response": outcome.settlement },
      };
  }
}

const toolError = (text: string) => ({ isError: true, content: [{ type: "text", text }] });
const rpcResult = (id: unknown, result: unknown) => ({ jsonrpc: "2.0", id, result });
const rpcError = (id: unknown, code: number, message: string) => ({ jsonrpc: "2.0", id, error: { code, message } });
