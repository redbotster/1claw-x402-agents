/**
 * A2A (v0.3, JSON-RPC transport) at POST /a2a, with the a2a-x402 payment extension.
 *
 * Request: message/send with a data part { "skill": "<tool name>", "input": { ... } }.
 * Flow:
 *   1. no payment     → Task { state: "input-required" },
 *                        metadata["x402.payment.status"] = "payment-required",
 *                        metadata["x402.payment.required"] = PaymentRequired
 *   2. client resends  message { taskId, metadata["x402.payment.payload"] = PaymentPayload }
 *   3. paid           → Task { state: "completed", artifacts: [data] },
 *                        metadata["x402.payment.status"] = "payment-completed",
 *                        metadata["x402.payment.receipts"] = [SettleResponse]
 * Sending the data part and the payment payload in one message also works.
 */
import { randomUUID } from "node:crypto";
import type { PaymentPayload } from "@x402/core/types";
import type { Paywall, PublicPricing } from "./payments.js";
import { ToolInputError, type ToolRunner } from "./tools.js";
import type { AgentConfig } from "./types.js";

export const X402_A2A_EXTENSION = "https://github.com/google-agentic-commerce/a2a-x402/blob/main/spec/v0.1";

type Part =
  | { kind: "text"; text: string }
  | { kind: "data"; data: Record<string, unknown> };

interface Message {
  kind: "message";
  role: "user" | "agent";
  messageId: string;
  parts: Part[];
  taskId?: string;
  contextId?: string;
  metadata?: Record<string, unknown>;
}

interface Task {
  kind: "task";
  id: string;
  contextId: string;
  status: { state: string; message?: Message; timestamp: string };
  artifacts?: Array<{ artifactId: string; name: string; parts: Part[] }>;
  history?: Message[];
  metadata?: Record<string, unknown>;
}

const TTL_MS = 15 * 60 * 1000;

/** Pending tasks awaiting payment. In-memory: run one instance per agent, or move to Redis. */
export class TaskStore {
  private tasks = new Map<string, { task: Task; skill?: string; input?: Record<string, unknown>; expires: number }>();
  get(id: string) {
    const e = this.tasks.get(id);
    if (e && e.expires < Date.now()) this.tasks.delete(id);
    return this.tasks.get(id);
  }
  put(task: Task, skill?: string, input?: Record<string, unknown>) {
    this.tasks.set(task.id, { task, skill, input, expires: Date.now() + TTL_MS });
    if (this.tasks.size > 10_000) this.tasks.delete(this.tasks.keys().next().value!);
  }
}

export function agentCard(agent: AgentConfig, baseUrl: string, paywall: PublicPricing) {
  return {
    protocolVersion: "0.3.0",
    name: agent.name,
    description: agent.description,
    url: `${baseUrl}/a2a`,
    preferredTransport: "JSONRPC",
    version: agent.version,
    iconUrl: `${baseUrl}/icon.svg`,
    documentationUrl: `${baseUrl}/`,
    provider: { organization: "1Claw Directory", url: "https://1claw.co/directory" },
    capabilities: {
      streaming: false,
      pushNotifications: false,
      stateTransitionHistory: false,
      extensions: [
        {
          uri: X402_A2A_EXTENSION,
          description: `Paid in USDC via x402 on ${paywall.network}; revenue goes to this agent's wallet ${paywall.payTo}`,
          required: true,
          params: { network: paywall.network, payTo: paywall.payTo },
        },
      ],
    },
    defaultInputModes: ["application/json"],
    defaultOutputModes: ["application/json"],
    skills: agent.tools.map((t) => ({
      id: t.name,
      name: t.title,
      description: `${t.description}\n\nPrice: ${t.price} USDC per call. Send a data part {"skill":"${t.name}","input":{...}}.`,
      tags: [...agent.tags, ...t.tags],
      examples: t.examples.map((e) => JSON.stringify({ skill: t.name, input: e })),
      inputModes: ["application/json"],
      outputModes: ["application/json"],
    })),
  };
}

export async function handleA2a(
  body: any,
  ctx: { runner: ToolRunner; paywall: Paywall; store: TaskStore },
): Promise<unknown> {
  const id = body?.id ?? null;
  if (body?.jsonrpc !== "2.0") return rpcError(id, -32600, "Invalid Request");
  switch (body.method) {
    case "message/send":
      return rpcResult(id, await send(body.params?.message, ctx));
    case "tasks/get": {
      const entry = ctx.store.get(body.params?.id);
      return entry ? rpcResult(id, entry.task) : rpcError(id, -32001, "Task not found");
    }
    case "tasks/cancel": {
      const entry = ctx.store.get(body.params?.id);
      if (!entry) return rpcError(id, -32001, "Task not found");
      entry.task.status = { state: "canceled", timestamp: now() };
      return rpcResult(id, entry.task);
    }
    case "message/stream":
    case "tasks/resubscribe":
      return rpcError(id, -32004, "Streaming is not supported");
    default:
      return rpcError(id, -32601, `Method not found: ${body.method}`);
  }
}

async function send(message: Message | undefined, ctx: { runner: ToolRunner; paywall: Paywall; store: TaskStore }): Promise<Task> {
  if (!message?.parts) return failed(randomUUID(), randomUUID(), "message.parts is required");

  const prior = message.taskId ? ctx.store.get(message.taskId) : undefined;
  const taskId = prior?.task.id ?? randomUUID();
  const contextId = message.contextId ?? prior?.task.contextId ?? randomUUID();

  const dataPart = message.parts.find((p): p is Extract<Part, { kind: "data" }> => p.kind === "data");
  const skill = (dataPart?.data.skill ?? dataPart?.data.tool ?? prior?.skill) as string | undefined;
  const input = (dataPart?.data.input ?? dataPart?.data.arguments ?? prior?.input ?? {}) as Record<string, unknown>;

  const tool = skill ? ctx.runner.get(skill) : undefined;
  if (!tool) {
    const skills = ctx.runner.agent.tools.map((t) => t.name).join(", ");
    return failed(taskId, contextId, `Send a data part {"skill": one of [${skills}], "input": {...}}.`);
  }

  let args: Record<string, unknown>;
  try {
    args = ctx.runner.validate(tool, input);
  } catch (e) {
    if (e instanceof ToolInputError) return failed(taskId, contextId, e.message);
    throw e;
  }

  const payload = message.metadata?.["x402.payment.payload"] as PaymentPayload | undefined;
  const outcome = await ctx.paywall.charge(tool, payload, () => ctx.runner.run(tool, args));

  if (outcome.status === "payment_required") {
    const meta = { "x402.payment.status": "payment-required", "x402.payment.required": outcome.paymentRequired };
    const task: Task = {
      kind: "task",
      id: taskId,
      contextId,
      status: {
        state: "input-required",
        timestamp: now(),
        message: agentMessage(taskId, contextId, [{ kind: "text", text: `Payment required: ${tool.price} USDC.` }], meta),
      },
      metadata: meta,
    };
    ctx.store.put(task, tool.name, args);
    return task;
  }
  if (outcome.status === "tool_error") {
    return failed(taskId, contextId, `${outcome.error.message} (you were not charged)`, { "x402.payment.status": "payment-failed" });
  }

  const meta = { "x402.payment.status": "payment-completed", "x402.payment.receipts": [outcome.settlement] };
  const task: Task = {
    kind: "task",
    id: taskId,
    contextId,
    status: { state: "completed", timestamp: now(), message: agentMessage(taskId, contextId, [{ kind: "text", text: "Done." }], meta) },
    artifacts: [{ artifactId: randomUUID(), name: tool.name, parts: [{ kind: "data", data: outcome.result as Record<string, unknown> }] }],
    metadata: meta,
  };
  ctx.store.put(task);
  return task;
}

function failed(id: string, contextId: string, text: string, metadata?: Record<string, unknown>): Task {
  return { kind: "task", id, contextId, status: { state: "failed", timestamp: now(), message: agentMessage(id, contextId, [{ kind: "text", text }], metadata) }, metadata };
}

function agentMessage(taskId: string, contextId: string, parts: Part[], metadata?: Record<string, unknown>): Message {
  return { kind: "message", role: "agent", messageId: randomUUID(), taskId, contextId, parts, metadata };
}

const now = () => new Date().toISOString();
const rpcResult = (id: unknown, result: unknown) => ({ jsonrpc: "2.0", id, result });
const rpcError = (id: unknown, code: number, message: string) => ({ jsonrpc: "2.0", id, error: { code, message } });
