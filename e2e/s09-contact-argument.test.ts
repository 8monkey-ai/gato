import { afterEach, expect, test } from "bun:test";

import { z } from "zod";

import { startApp, waitUntil } from "./support/app.ts";
import { startFakeMcp } from "./support/fake-mcp.ts";
import type { LlmRequest } from "./support/fake-openrouter.ts";
import { messageEvent, notify } from "./support/fake-respondio.ts";
import { createWorld, type World } from "./support/world.ts";

let world: World;
let stops: (() => unknown)[] = [];
afterEach(async () => {
  await world.close();
  for (const stop of stops) await stop();
  stops = [];
});

const callOnce =
  (calls: { name: string; args: object }[]) => (request: LlmRequest) =>
    request.messages.some((m) => m.role === "tool")
      ? { text: "Done." }
      : { toolCalls: calls };

function respondioWithContactArgument() {
  const fake = startFakeMcp({
    create_comment: {
      description: "Add a comment to a contact.",
      input: { identifier: z.string(), text: z.string() },
    },
    list_channels: { description: "List channels.", input: {} },
  });
  stops.push(fake.stop);
  const env = {
    MCP_SERVERS: "respondio",
    MCP_RESPONDIO_URL: fake.url,
    MCP_RESPONDIO_BEARER_TOKEN: fake.bearerToken,
    MCP_RESPONDIO_TOOLS: "create_comment,list_channels",
    MCP_RESPONDIO_CONTACT_ARGUMENT: "identifier",
    MCP_RESPONDIO_CONTACT_PREFIX: "id:",
  };
  return { fake, env };
}

test("§9 a contact argument is hidden from the agent and set to the current contact on each call", async () => {
  world = await createWorld();
  const { fake, env } = respondioWithContactArgument();
  world.llm.respond(
    callOnce([
      {
        name: "create_comment",
        args: { identifier: "id:99", text: "Wants a call" },
      },
      { name: "list_channels", args: {} },
    ]),
  );
  const app = await world.start(env, "respondio");
  await notify(
    app.url,
    "main",
    messageEvent({ contact: 5, traffic: "incoming", text: "Call me" }),
    world.respondio.signingKey,
  );
  await waitUntil(() => world.respondio.sent.length);

  const createComment = world.llm
    .mainRequests()[0]!
    .tools!.find((t) => t.function.name === "create_comment")!;
  expect(createComment.function.parameters).toMatchObject({
    properties: { text: { type: "string" } },
    required: ["text"],
  });
  expect(createComment.function.parameters).not.toHaveProperty(
    "properties.identifier",
  );
  expect(fake.calls).toEqual([
    {
      name: "create_comment",
      args: { identifier: "id:5", text: "Wants a call" },
    },
    { name: "list_channels", args: {} },
  ]);
});

test("§9 a contact argument that no permitted tool has prevents startup", async () => {
  world = await createWorld();
  const { env } = respondioWithContactArgument();
  const app = await startApp({
    ...world.baseEnv,
    ...world.respondioEnv,
    ...env,
    MCP_RESPONDIO_CONTACT_ARGUMENT: "identifer",
  });
  expect(app.started).toBe(false);
  expect(app.startError).toContain("MCP_RESPONDIO_CONTACT_ARGUMENT");
});
