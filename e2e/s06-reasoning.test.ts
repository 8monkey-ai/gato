import { afterEach, expect, test } from "bun:test";

import { MagickFormat } from "@imagemagick/magick-wasm";

import { readChat, waitUntil, writeChat } from "./support/app.ts";
import {
  isPreparationCall,
  isSummaryCall,
  type LlmRequest,
} from "./support/fake-openrouter.ts";
import { image } from "./support/images.ts";
import { createWorld, type World } from "./support/world.ts";

let world: World;
afterEach(async () => world.close());

const chat = () => readChat(world.dataDir, world.telegram.connectionId, "42");
const turnEntry = () =>
  waitUntil(async () => (await chat()).find((e) => e.tag === "turn"));
const hasToolResult = (r: LlmRequest) =>
  r.messages.some((m) => m.role === "tool");
const sentModels = () =>
  world.llm.requests.map((r) => [r.metadata?.call_type, r.model, r.reasoning]);

async function greet(env: Record<string, string>) {
  world = await createWorld();
  await world.start(env);
  world.telegram.push(42, { text: "Hi" });
  await turnEntry();
}

async function sendPhoto(env: Record<string, string>) {
  world = await createWorld();
  world.telegram.files.set("p", image(MagickFormat.Jpeg));
  world.llm.respond((r) =>
    isPreparationCall(r) ? { text: "A cup." } : { text: "Nice cup." },
  );
  await world.start(env);
  world.telegram.push(42, {
    photo: [{ file_id: "p", file_unique_id: "p", width: 1, height: 1 }],
  });
  await turnEntry();
}

test("§6 each model's effort goes to every call of that model", async () => {
  world = await createWorld();
  world.telegram.files.set("p", image(MagickFormat.Jpeg));
  world.llm.respond((r) =>
    isPreparationCall(r)
      ? { text: "A cup." }
      : hasToolResult(r)
        ? { text: "Nice cup." }
        : { toolCalls: [{ name: "read_skill", args: { skill: "menu" } }] },
  );
  await world.start({
    AGENT_MODEL: "test/agent:low",
    IMAGE_PREPARATION_MODEL: "test/vision:high",
  });
  world.telegram.push(42, {
    photo: [{ file_id: "p", file_unique_id: "p", width: 1, height: 1 }],
  });
  await turnEntry();

  expect(sentModels()).toEqual([
    ["preparation", "test/vision", { effort: "high" }],
    ["message", "test/agent", { effort: "low" }],
    ["message", "test/agent", { effort: "low" }],
  ]);
});

test("§6 a model without an effort sends no effort", async () => {
  await greet({});
  expect(sentModels()).toEqual([["message", "test/agent", undefined]]);
});

test("§6 an omitted summary model takes the base model with its effort", async () => {
  world = await createWorld();
  const old = new Date(Date.now() - 5 * 86_400_000).toISOString();
  await writeChat(
    world.dataDir,
    world.telegram.connectionId,
    "42",
    `[${old}] customer {"ref":"a"}\n  I need 40 cups\n`,
  );
  world.llm.respond((r) =>
    isSummaryCall(r) ? { text: "Notes" } : { text: "Hello again." },
  );
  await world.start({ AGENT_MODEL: "test/agent:medium" });
  world.telegram.push(42, { text: "Hi" });
  await turnEntry();

  expect(sentModels()).toEqual([
    ["summary", "test/agent", { effort: "medium" }],
    ["message", "test/agent", { effort: "medium" }],
  ]);
});

test("§6 a last segment that is not an effort stays part of the model name", async () => {
  await sendPhoto({
    AGENT_MODEL: "test/agent:free",
    IMAGE_PREPARATION_MODEL: "test/vision:max",
  });
  expect(sentModels()).toEqual([
    ["preparation", "test/vision:max", undefined],
    ["message", "test/agent:free", undefined],
  ]);
});

test("§6 an effort after a gateway variant asks that variant for the effort", async () => {
  await greet({ AGENT_MODEL: "test/agent:free:high" });
  expect(sentModels()).toEqual([
    ["message", "test/agent:free", { effort: "high" }],
  ]);
});

test("§6 the startup model check ignores the effort", async () => {
  world = await createWorld();
  const app = await world.start({
    AGENT_MODEL: "test/agent:low",
    IMAGE_PREPARATION_MODEL: "test/vision:xhigh",
  });
  expect(app.started).toBe(true);
  expect(app.logs.map((l) => l.event)).not.toContain("models.not_listed");
});

test("§6 an effort on the audio transcription model is not sent, because transcription has no reasoning", async () => {
  world = await createWorld();
  world.telegram.files.set("v", new Uint8Array([79, 103, 103, 83]));
  const app = await world.start({ AUDIO_PREPARATION_MODEL: "test/audio:high" });
  world.telegram.push(42, {
    voice: { file_id: "v", file_unique_id: "v", duration: 1 },
  });
  await turnEntry();

  expect(world.llm.transcriptions.map((r) => r.model)).toEqual(["test/audio"]);
  expect(app.logs.map((l) => l.event)).not.toContain("models.not_listed");
});

test("§6 the model's reasoning is never delivered or recorded", async () => {
  world = await createWorld();
  world.llm.respond(() => ({
    reasoning: "The customer seems impatient.",
    text: "Hello.",
  }));
  await world.start();
  world.telegram.push(42, { text: "Hi" });
  await turnEntry();

  expect(world.telegram.sent.map((s) => s.text)).toEqual(["Hello."]);
  expect((await chat()).map((e) => e.text)).toEqual([
    "Hi",
    "Hello.",
    undefined,
  ]);
});
