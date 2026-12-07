import { afterEach, expect, test } from "bun:test";

import { readChat, startApp, waitUntil } from "./support/app.ts";
import {
  isPreparationCall,
  type LlmRequest,
} from "./support/fake-openrouter.ts";
import { createWorld, type World } from "./support/world.ts";

let world: World;
afterEach(async () => world.close());

const chat = () => readChat(world.dataDir, world.telegram.connectionId, "42");
const turnEntry = () =>
  waitUntil(async () => (await chat()).find((e) => e.tag === "turn"));
const hasToolResult = (r: LlmRequest) =>
  r.messages.some((m) => m.role === "tool");

test("§6 a configured reasoning effort goes to every agent call of the turn, but not to preparation", async () => {
  world = await createWorld();
  world.telegram.files.set("p", new Uint8Array([1, 2, 3]));
  world.llm.respond((r) =>
    isPreparationCall(r)
      ? { text: "A cup." }
      : hasToolResult(r)
        ? { text: "Nice cup." }
        : { toolCalls: [{ name: "read_skill", args: { skill: "menu" } }] },
  );
  await world.start({
    AGENT_REASONING_EFFORT: "low",
    IMAGE_PREPARATION_MODEL: "test/vision",
  });
  world.telegram.push(42, {
    photo: [{ file_id: "p", file_unique_id: "p", width: 1, height: 1 }],
  });
  await turnEntry();

  expect(
    world.llm.requests.map((r) => [r.metadata?.call_type, r.reasoning]),
  ).toEqual([
    ["preparation", undefined],
    ["message", { effort: "low" }],
    ["message", { effort: "low" }],
  ]);
});

test("§6 without a reasoning effort setting the agent call asks for high effort", async () => {
  world = await createWorld();
  await world.start();
  world.telegram.push(42, { text: "Hi" });
  await turnEntry();

  expect(world.llm.requests.map((r) => r.reasoning)).toEqual([
    { effort: "high" },
  ]);
});

test("§6 an invalid reasoning effort stops the startup with an explanation", async () => {
  world = await createWorld();
  const app = await startApp({
    ...world.baseEnv,
    ...world.telegramEnv,
    AGENT_REASONING_EFFORT: "max",
  });
  expect(app.started).toBe(false);
  expect(app.startError).toContain("AGENT_REASONING_EFFORT");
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
