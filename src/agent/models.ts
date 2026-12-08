import { createOpenAI } from "@ai-sdk/openai";
import { createOpenRouter } from "@openrouter/ai-sdk-provider";
import { type LanguageModel, wrapLanguageModel } from "ai";

import type { Config } from "../config.ts";
import { log } from "../log.ts";

const efforts = ["none", "minimal", "low", "medium", "high", "xhigh"] as const;
const isEffort = (value: string): value is (typeof efforts)[number] =>
  (efforts as readonly string[]).includes(value);

// Only the last segment can be an effort, so gateway variants such as `:free` stay in the name.
function parseModel(setting: string) {
  const at = setting.lastIndexOf(":");
  const effort = setting.slice(at + 1);
  return at > 0 && isEffort(effort)
    ? { id: setting.slice(0, at), effort }
    : { id: setting };
}

export function createGateway(config: Config["openrouter"]) {
  const provider = createOpenRouter({ ...config, compatibility: "strict" });
  // The OpenRouter provider has no transcription model, and OpenRouter accepts the OpenAI transcription request.
  const transcription = createOpenAI(config);
  return {
    language: (setting: string) => {
      const { id, effort } = parseModel(setting);
      return provider(id, effort ? { reasoning: { effort } } : {});
    },
    // Transcription has no reasoning, so the effort of the setting is not sent.
    transcription: (setting: string) =>
      transcription.transcription(parseModel(setting).id),
  };
}

export async function checkModels(config: Config) {
  // The default list has only text-output models, so transcription models are missing from it.
  const url = `${config.openrouter.baseURL}/models?output_modalities=all`;
  const response = await fetch(url, {
    headers: { authorization: `Bearer ${config.openrouter.apiKey}` },
    signal: AbortSignal.timeout(15_000),
  }).catch((error: unknown) => {
    throw new Error(
      `The model gateway ${url} cannot be reached: ${String(error)}`,
    );
  });
  if (!response.ok)
    throw new Error(
      `The model gateway ${url} answered HTTP ${response.status}`,
    );
  const { data } = (await response.json()) as { data: { id: string }[] };
  const known = new Set(data.map((model) => model.id));
  const { agent, summary, preparation } = config.models;
  const configured = new Set(
    [agent, summary, ...Object.values(preparation)]
      .filter((setting) => setting !== undefined)
      .map((setting) => parseModel(setting).id),
  );
  const missing = [...configured].filter((id) => !known.has(id));
  // Gateways can resolve their own model names, for example agent aliases, only when they are called.
  if (missing.length) log.warn("models.not_listed", { models: missing });
}

// The gateway records the request metadata for observability.
export function withCallMetadata(
  model: Exclude<LanguageModel, string>,
  metadata: Record<string, string>,
) {
  return wrapLanguageModel({
    model,
    middleware: {
      transformParams: ({ params }) =>
        Promise.resolve({
          ...params,
          providerOptions: {
            ...params.providerOptions,
            openrouter: { ...params.providerOptions?.openrouter, metadata },
          },
        }),
    },
  });
}

export class WorkLimitError extends Error {}

export function createBudget(
  limits: Config["turn"],
  interruption: AbortSignal,
) {
  const deadline = AbortSignal.timeout(limits.timeoutMs);
  let calls = 0;
  const count = () => {
    if (++calls > limits.maxModelCalls) {
      throw new WorkLimitError(
        `The turn reached its limit of ${limits.maxModelCalls} model calls`,
      );
    }
  };
  return {
    signal: AbortSignal.any([interruption, deadline]),
    timedOut: () => deadline.aborted,
    limit: (model: Exclude<LanguageModel, string>) =>
      wrapLanguageModel({
        model,
        middleware: {
          wrapGenerate: async ({ doGenerate }) => {
            count();
            return doGenerate();
          },
          wrapStream: async ({ doStream }) => {
            count();
            return doStream();
          },
        },
      }),
    limitTranscription: (
      model: ReturnType<ReturnType<typeof createGateway>["transcription"]>,
    ) => ({
      specificationVersion: model.specificationVersion,
      provider: model.provider,
      modelId: model.modelId,
      doGenerate: (options: Parameters<typeof model.doGenerate>[0]) => {
        count();
        return model.doGenerate(options);
      },
    }),
  };
}

export type Budget = ReturnType<typeof createBudget>;
