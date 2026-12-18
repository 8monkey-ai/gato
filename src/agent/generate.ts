import {
  type LanguageModel,
  stepCountIs,
  streamText,
  type TextStreamPart,
  type ToolSet,
  type TranscriptionModel,
} from "ai";

import type { Connection } from "../channels/channel.ts";
import type { Config } from "../config.ts";
import { latestMonth, latestMonthStart } from "../conversation/history.ts";
import type { createDelivery } from "../delivery/deliver.ts";
import { createPartSplitter } from "../delivery/parts.ts";
import { log, redact, reportProblems } from "../log.ts";
import type { Trigger } from "../record/chat-file.ts";
import type { Conversation } from "../record/store.ts";
import {
  type Instructions,
  loadInstructions,
  skillCatalogue,
} from "../skills/skills.ts";
import type { McpServer } from "../tools/mcp.ts";
import { buildContext, summaryMessage } from "./context.ts";
import type { Budget, createGateway } from "./models.ts";
import { createPreparer } from "./preparation.ts";
import { fillTemplate, loadPrompts, type Prompts } from "./prompts.ts";
import { contactSummary } from "./summary.ts";
import { openTools } from "./tools.ts";

export type AgentDeps = {
  config: Config;
  gateway: ReturnType<typeof createGateway>;
  mcpServers: readonly McpServer[];
};

export type Turn = {
  id: string;
  conversation: Conversation;
  connection: Connection;
  trigger: Trigger;
  budget: Budget;
  model: (modelId: string, callType: string) => LanguageModel;
  transcriptionModel: (modelId: string) => TranscriptionModel;
  delivery: ReturnType<typeof createDelivery>;
};

type Inputs = Awaited<ReturnType<typeof loadInputs>>;

export async function loadInputs(config: Config, conversation: Conversation) {
  const now = new Date();
  const [loaded, instructions, { entries }] = await Promise.all([
    loadPrompts(config.promptsDir),
    loadInstructions(config.skillsDir, config.country),
    // The summary source is also the latest month.
    conversation.read(
      config.recentHistoryOnly
        ? latestMonthStart(now, config.timezone)
        : new Date(0),
    ),
  ]);
  return { ...loaded, instructions, entries, now };
}

export async function generate(
  deps: AgentDeps,
  turn: Turn,
  loading: Promise<Inputs>,
): Promise<boolean> {
  const { config } = deps;
  const { conversation, connection, budget } = turn;
  const inputs = await loading;
  const { prompts, problems, instructions } = inputs;
  reportProblems("prompts.problems", problems);
  reportProblems("skills.problems", instructions.problems);
  const [messages, tools] = await Promise.allSettled([
    turnMessages(config, inputs, turn),
    openTools({
      instructions,
      prompts,
      conversation,
      connection,
      mcpServers: deps.mcpServers,
    }),
  ]);
  if (messages.status === "rejected") {
    if (tools.status === "fulfilled") await tools.value.close();
    throw messages.reason;
  }
  if (tools.status === "rejected") throw tools.reason;
  try {
    const result = streamText({
      model: turn.model(
        config.models.agent,
        turn.trigger === "nudge" ? "nudge" : "message",
      ),
      instructions: systemPrompt(config, prompts, turn, instructions),
      messages: messages.value,
      tools: tools.value.tools,
      // The budget stops the turn at the limit and reports it; a lower stop would hide that.
      stopWhen: stepCountIs(config.turn.maxModelCalls + 1),
      abortSignal: budget.signal,
    });
    return await consume(result.stream, turn, config.delivery.boundary);
  } finally {
    await tools.value.close();
  }
}

async function turnMessages(
  config: Config,
  { prompts, entries, now }: Inputs,
  turn: Turn,
) {
  const { conversation, connection, budget } = turn;
  const prepare = createPreparer({
    models: config.models.preparation,
    prompts,
    model: (modelId) => turn.model(modelId, "preparation"),
    transcriptionModel: turn.transcriptionModel,
    signal: budget.signal,
    conversation,
  });
  const [summary, history] = await Promise.allSettled([
    contactSummary(conversation, entries, {
      model: turn.model(config.models.summary, "summary"),
      prompt: prompts.summary,
      timezone: config.timezone,
      signal: budget.signal,
    }),
    buildContext(
      conversation,
      config.recentHistoryOnly
        ? latestMonth(entries, now, config.timezone)
        : entries,
      connection,
      prepare,
    ),
  ]);
  if (history.status === "rejected") throw history.reason;
  if (summary.status === "rejected") throw summary.reason;
  const messages = summary.value
    ? [summaryMessage(summary.value), ...history.value]
    : history.value;
  // Model gateways refuse a request that ends with an assistant message.
  const endsWithTeam = messages.at(-1)?.role === "assistant";
  const trigger =
    turn.trigger === "nudge"
      ? prompts.nudge
      : endsWithTeam
        ? prompts.continue
        : undefined;
  if (trigger) messages.push({ role: "user", content: trigger });
  return messages;
}

function systemPrompt(
  config: Config,
  prompts: Prompts,
  turn: Turn,
  instructions: Instructions,
) {
  return fillTemplate(prompts.conversation, {
    channel: turn.connection.label,
    contact: turn.conversation.contact,
    today: new Intl.DateTimeFormat("en-GB", {
      timeZone: config.timezone,
      dateStyle: "full",
    }).format(),
    timezone: config.timezone,
    message_boundary: JSON.stringify(config.delivery.boundary).slice(1, -1),
    business_instructions: instructions.business,
    skills: skillCatalogue(instructions),
  });
}

async function consume(
  stream: AsyncIterable<TextStreamPart<ToolSet>>,
  turn: Turn,
  boundary: string,
) {
  let generated = false;
  const splitter = createPartSplitter(boundary, (part) => {
    generated = true;
    turn.delivery.enqueue(part);
  });
  try {
    for await (const part of stream) {
      if (part.type === "text-delta") splitter.push(part.text);
      if (part.type === "text-end") splitter.flush();
      if (part.type === "tool-result" || part.type === "tool-error")
        await recordTool(turn, part);
      if (part.type === "error") throw part.error;
    }
    splitter.flush();
  } catch (error) {
    const unsent = splitter.pending();
    if (unsent) await turn.delivery.recordUnsent(unsent);
    throw error;
  }
  return generated;
}

async function recordTool(
  turn: Turn,
  part: Extract<
    TextStreamPart<ToolSet>,
    { type: "tool-result" | "tool-error" }
  >,
) {
  const failed = part.type === "tool-error";
  const result = failed
    ? { error: redact(String(part.error)) }
    : { output: part.output as unknown };
  log.info("tool.called", {
    contact: turn.conversation.contact,
    turn: turn.id,
    tool: part.toolName,
    failed,
  });
  await turn.conversation.lock(async (edit) => {
    edit.add({
      kind: "tool",
      at: new Date().toISOString(),
      turn: turn.id,
      name: part.toolName,
      ...(failed ? { failed } : {}),
      text: JSON.stringify({ input: part.input as unknown, ...result }),
    });
    await edit.save();
  });
}
