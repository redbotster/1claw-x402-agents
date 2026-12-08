/**
 * Resolves the address this agent is paid at, and refuses to start when it
 * cannot prove that address belongs to this agent.
 *
 * x402 "exact" payments are EIP-3009 USDC transfers from the buyer straight to
 * `payTo`, so whatever this returns is where every payment lands. No funds pass
 * through this server or through any shared wallet.
 *
 * Sources, strongest first:
 *   1. The agent's own 1Claw signing key (chain "ethereum", which 1Claw uses for
 *      Base too). The private key lives in 1Claw's HSM; nothing here can move funds.
 *   2. PAY_TO from the environment. Set by `npm run register`, which reads it from
 *      the same 1Claw signing key. When both exist they must match.
 */
import { getAddress, isAddress, zeroAddress } from "viem";
import type { Env } from "./env.js";
import { agentToken } from "./oneclaw.js";

export interface PayoutWallet {
  address: `0x${string}`;
  source: "1claw" | "env";
  /** 1Claw agent id the wallet belongs to, when known. */
  agentId?: string;
  signingKeyId?: string;
}

interface SigningKey {
  id: string;
  chain: string;
  address: string | null;
  is_active: boolean;
}

export class WalletError extends Error {}

export async function resolvePayoutWallet(
  env: Env,
  fetchImpl: typeof fetch = fetch,
): Promise<PayoutWallet> {
  const fromEnv = env.PAY_TO ? normalize(env.PAY_TO, "PAY_TO") : undefined;
  const from1Claw = await readOneClawWallet(env, fetchImpl);

  if (from1Claw && fromEnv && from1Claw.address !== fromEnv) {
    throw new WalletError(
      `PAY_TO (${fromEnv}) does not match this agent's 1Claw wallet (${from1Claw.address}). ` +
        `Refusing to start so payments are not sent to the wrong wallet. ` +
        `Fix PAY_TO or re-run \`npm run register\`.`,
    );
  }
  if (from1Claw) return from1Claw;

  if (fromEnv) {
    if (!env.ALLOW_UNVERIFIED_PAY_TO) {
      throw new WalletError(
        `PAY_TO is set but cannot be checked against a 1Claw wallet (no ONECLAW_AGENT_ID plus ` +
          `ONECLAW_AGENT_TOKEN or ONECLAW_AGENT_API_KEY). Set those, or set ` +
          `ALLOW_UNVERIFIED_PAY_TO=true for local development only.`,
      );
    }
    return { address: fromEnv, source: "env" };
  }

  throw new WalletError(
    "No payout wallet. Run `npm run register -- <agent>` to give this agent a 1Claw wallet, " +
      "or set PAY_TO with ALLOW_UNVERIFIED_PAY_TO=true for local development.",
  );
}

async function readOneClawWallet(env: Env, fetchImpl: typeof fetch): Promise<PayoutWallet | undefined> {
  const agentId = env.ONECLAW_AGENT_ID;
  if (!agentId) return undefined;
  const token = await agentToken(env, fetchImpl);
  if (!token) return undefined;

  const res = await fetchImpl(`${env.ONECLAW_API_URL}/v1/agents/${agentId}/signing-keys`, {
    headers: { Authorization: `Bearer ${token}`, Accept: "application/json" },
  });
  if (!res.ok) {
    throw new WalletError(`1Claw signing-keys lookup failed: HTTP ${res.status} ${await res.text()}`);
  }
  const body = (await res.json()) as { keys?: SigningKey[] };
  const evm = (body.keys ?? []).filter((k) => k.chain === "ethereum" && k.is_active && k.address);
  if (evm.length === 0) {
    throw new WalletError(
      `1Claw agent ${agentId} has no active "ethereum" signing key. ` +
        `Create one: POST /v1/agents/${agentId}/signing-keys {"chain":"ethereum"} (npm run register does this).`,
    );
  }
  if (evm.length > 1) {
    throw new WalletError(
      `1Claw agent ${agentId} has ${evm.length} active "ethereum" keys; deactivate all but one ` +
        `so the payout address is unambiguous.`,
    );
  }
  const key = evm[0]!;
  return { address: normalize(key.address!, "1Claw signing key"), source: "1claw", agentId, signingKeyId: key.id };
}

function normalize(value: string, label: string): `0x${string}` {
  if (!isAddress(value, { strict: false })) throw new WalletError(`${label} is not an EVM address: ${value}`);
  const addr = getAddress(value);
  if (addr === zeroAddress) throw new WalletError(`${label} is the zero address`);
  return addr;
}
