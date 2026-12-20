import { AnthropicMessagesProvider, type ModelProvider, modelListPrice, type ModelRequest, type ModelResponse } from "@future-agi/omega-core";
import type { LogEvent, Write } from "./log.ts";
import type { Settings } from "./settings.ts";

export const MAX_OUTPUT_TOKENS = 4_000;

export class SpendCapReached extends Error {
  constructor(spent: number, cap: number) {
    super(`The agents' spend cap is reached: $${spent.toFixed(4)} of $${cap.toFixed(2)} used, and one more call could pass it.`);
    this.name = "SpendCapReached";
  }
}

/**
 * What the agents have spent, worked out from the log alone, so it survives a restart. A call that never reported
 * back counts at the most it could have cost.
 */
export function spentUsd(events: readonly LogEvent[]): number {
  const calls = new Map<string, number>();
  for (const { kind, data } of events) {
    if (kind === "model.started") calls.set(String(data.call), Number(data.maxUsd));
    if (kind === "model.finished") calls.set(String(data.call), Number(data.usd));
  }
  return [...calls.values()].reduce((sum, usd) => sum + usd, 0);
}

/** Wraps a model so that every call is logged with its cost, and none starts that could pass the night's cap. */
export function meteredModel(inner: ModelProvider, capUsd: number, write: Write, events: () => LogEvent[]): ModelProvider {
  const price = modelListPrice(`anthropic:${inner.id}`);
  if (!price) throw new Error(`No list price is known for ${inner.id}, so its cost cannot be capped.`);
  const writePrice = price.cacheWritePerMillionUsd ?? price.inputPerMillionUsd;
  const costOf = ({ usage }: ModelResponse): number | undefined => {
    if (usage?.inputTokens === undefined || usage.outputTokens === undefined) return undefined;
    const read = usage.cacheReadInputTokens ?? 0;
    const written = usage.cacheWriteInputTokens ?? 0;
    const plain = Math.max(0, usage.inputTokens - read - written);
    return (plain * price.inputPerMillionUsd + read * (price.cacheReadPerMillionUsd ?? price.inputPerMillionUsd) + written * writePrice + usage.outputTokens * price.outputPerMillionUsd) / 1_000_000;
  };

  return {
    id: inner.id,
    supports: inner.supports,
    async generate(request: ModelRequest): Promise<ModelResponse> {
      // At most one token per character, all at the dearer cache-write price, plus the longest answer allowed.
      const maxUsd = (JSON.stringify([request.messages, request.tools]).length * writePrice + MAX_OUTPUT_TOKENS * price.outputPerMillionUsd) / 1_000_000;
      const spent = spentUsd(events());
      // Omega tells its error handlers only an error's name, so the reason is logged here.
      const failed = (error: unknown) => write("crew", "model.failed", { message: (error instanceof Error ? error.message : String(error)).slice(0, 500) });
      if (spent + maxUsd > capUsd) {
        const refusal = new SpendCapReached(spent, capUsd);
        failed(refusal);
        throw refusal;
      }
      const call = String(write("crew", "model.started", { call: crypto.randomUUID(), model: inner.id, maxUsd }).data.call);
      let response: ModelResponse;
      try {
        response = await inner.generate(request);
      } catch (error) {
        failed(error);
        throw error;
      }
      const { inputTokens, outputTokens } = response.usage ?? {};
      write("crew", "model.finished", { call, usd: costOf(response) ?? maxUsd, inputTokens, outputTokens });
      return response;
    },
  };
}

export function claude(settings: Settings): ModelProvider {
  return new AnthropicMessagesProvider({
    id: settings.model,
    model: settings.model,
    authMode: "apiKey",
    token: () => settings.anthropicKey,
    maxTokens: MAX_OUTPUT_TOKENS,
    thinkingEffort: "low",
    timeoutMs: 60_000,
    totalTimeoutMs: 120_000,
  });
}
