/**
 * x402 paywall shared by the REST, MCP and A2A surfaces.
 *
 * Order of operations for a paid call:
 *   1. match the buyer's payload against OUR requirements (payTo = this agent's wallet)
 *   2. verify with the facilitator (signature, balance, amount, payTo)
 *   3. run the tool; if it fails, stop: nothing is settled, the buyer pays nothing
 *   4. settle: USDC moves on-chain from buyer to this agent's wallet
 *   5. only then return the data
 */
import { createFacilitatorConfig } from "@coinbase/x402";
import { HTTPFacilitatorClient, x402ResourceServer } from "@x402/core/server";
import type { PaymentPayload, PaymentRequired, PaymentRequirements, SettleResponse } from "@x402/core/types";
import { ExactEvmScheme } from "@x402/evm/exact/server";
import { NETWORKS, type Env, type NetworkId } from "./env.js";
import type { AgentConfig, ToolSpec } from "./types.js";
import type { PayoutWallet } from "./wallet.js";

export type ChargeResult<T> =
  | { status: "paid"; result: T; settlement: SettleResponse }
  | { status: "payment_required"; paymentRequired: PaymentRequired }
  | { status: "tool_error"; error: Error };

export interface PaywallOptions {
  agent: AgentConfig;
  wallet: PayoutWallet;
  network: NetworkId;
  baseUrl: string;
  server: x402ResourceServer;
  log?: (event: Record<string, unknown>) => void;
}

/** What the public (free) pages need to show prices: available before payments are set up. */
export type PublicPricing = Pick<Paywall, "network" | "payTo">;

export class Paywall {
  readonly payTo: `0x${string}`;
  readonly network: NetworkId;
  private readonly requirements = new Map<string, PaymentRequirements[]>();
  private readonly log: (event: Record<string, unknown>) => void;

  constructor(private readonly opts: PaywallOptions) {
    this.payTo = opts.wallet.address;
    this.network = opts.network;
    this.log = opts.log ?? ((e) => console.log(JSON.stringify(e)));
  }

  static async create(env: Env, agent: AgentConfig, wallet: PayoutWallet, baseUrl: string): Promise<Paywall> {
    const network = env.X402_NETWORK;
    const facilitator = new HTTPFacilitatorClient(facilitatorConfig(env));
    const server = new x402ResourceServer(facilitator).register(network, new ExactEvmScheme());
    await server.initialize();
    return new Paywall({ agent, wallet, network, baseUrl, server });
  }

  resourceUrl(tool: ToolSpec): string {
    return `${this.opts.baseUrl}/v1/tools/${tool.name}`;
  }

  async requirementsFor(tool: ToolSpec): Promise<PaymentRequirements[]> {
    const cached = this.requirements.get(tool.name);
    if (cached) return cached;
    const reqs = await this.opts.server.buildPaymentRequirements({
      scheme: "exact",
      network: this.network,
      payTo: this.payTo,
      price: tool.price,
      maxTimeoutSeconds: 120,
    });
    for (const r of reqs) assertOurWallet(r, this.payTo);
    this.requirements.set(tool.name, reqs);
    return reqs;
  }

  async paymentRequired(tool: ToolSpec, error = "Payment required"): Promise<PaymentRequired> {
    const { agent } = this.opts;
    return this.opts.server.createPaymentRequiredResponse(await this.requirementsFor(tool), {
      url: this.resourceUrl(tool),
      description: `${agent.name}: ${tool.summary}`,
      mimeType: "application/json",
      serviceName: agent.name,
      tags: [...agent.tags, ...tool.tags].slice(0, 10),
    }, error);
  }

  /** Verify → run → settle. `run` is only called after a valid payment is verified. */
  async charge<T>(tool: ToolSpec, payload: PaymentPayload | undefined, run: () => Promise<T>): Promise<ChargeResult<T>> {
    if (!payload) return { status: "payment_required", paymentRequired: await this.paymentRequired(tool) };

    const available = await this.requirementsFor(tool);
    const matched = this.opts.server.findMatchingRequirements(available, payload);
    if (!matched) {
      return {
        status: "payment_required",
        paymentRequired: await this.paymentRequired(tool, "Payment does not match this tool's price, network or payTo"),
      };
    }
    assertOurWallet(matched, this.payTo);

    const verified = await this.opts.server.verifyPayment(payload, matched);
    if (!verified.isValid) {
      this.log({ event: "x402.verify_failed", agent: this.opts.agent.slug, tool: tool.name, reason: verified.invalidReason });
      return {
        status: "payment_required",
        paymentRequired: await this.paymentRequired(tool, verified.invalidMessage ?? verified.invalidReason ?? "Invalid payment"),
      };
    }

    let result: T;
    try {
      result = await run();
    } catch (error) {
      // Not settled: the signed authorization expires unused and the buyer keeps their USDC.
      this.log({ event: "x402.not_settled_tool_error", agent: this.opts.agent.slug, tool: tool.name, error: String(error) });
      return { status: "tool_error", error: error instanceof Error ? error : new Error(String(error)) };
    }

    const settlement = await this.opts.server.settlePayment(payload, matched);
    if (!settlement.success) {
      this.log({ event: "x402.settle_failed", agent: this.opts.agent.slug, tool: tool.name, reason: settlement.errorReason });
      return {
        status: "payment_required",
        paymentRequired: await this.paymentRequired(tool, settlement.errorMessage ?? settlement.errorReason ?? "Settlement failed"),
      };
    }

    this.log({
      event: "x402.settled",
      agent: this.opts.agent.slug,
      tool: tool.name,
      payTo: this.payTo,
      payer: settlement.payer,
      amount: settlement.amount ?? matched.amount,
      asset: matched.asset,
      network: settlement.network,
      tx: settlement.transaction,
    });
    return { status: "paid", result, settlement };
  }
}

function assertOurWallet(req: PaymentRequirements, payTo: string) {
  if (req.payTo.toLowerCase() !== payTo.toLowerCase()) {
    throw new Error(`Refusing payment requirement with payTo ${req.payTo}; this agent is paid at ${payTo}`);
  }
}

/** Coinbase CDP facilitator whenever CDP keys are set (Base + Base Sepolia); x402.org only as a keyless testnet fallback. */
export function facilitatorConfig(env: Env) {
  if (env.CDP_API_KEY_ID && env.CDP_API_KEY_SECRET) return createFacilitatorConfig(env.CDP_API_KEY_ID, env.CDP_API_KEY_SECRET);
  if (!NETWORKS[env.X402_NETWORK].testnet) {
    throw new Error("X402_NETWORK=eip155:8453 (Base mainnet) needs CDP_API_KEY_ID and CDP_API_KEY_SECRET for the Coinbase CDP facilitator.");
  }
  return { url: env.X402_FACILITATOR_URL };
}

export function facilitatorName(env: Env): string {
  return env.CDP_API_KEY_ID && env.CDP_API_KEY_SECRET ? "coinbase-cdp" : env.X402_FACILITATOR_URL;
}
