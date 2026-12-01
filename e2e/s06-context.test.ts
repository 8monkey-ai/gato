import { afterEach, expect, test } from "bun:test";

import { waitUntil } from "./support/app.ts";
import { systemText } from "./support/fake-openrouter.ts";
import { messageEvent, notify } from "./support/fake-respondio.ts";
import { createWorld, type World } from "./support/world.ts";

let world: World;
afterEach(async () => world.close());

const firstSystemPrompt = async () =>
  systemText(await waitUntil(() => world.llm.mainRequests()[0]));

test("§6 a respond.io turn gives the agent the contact id", async () => {
  world = await createWorld();
  const app = await world.start({}, "respondio");
  await notify(
    app.url,
    "main",
    messageEvent({ contact: 5, traffic: "incoming", text: "Hi" }),
    world.respondio.signingKey,
  );
  expect(await firstSystemPrompt()).toContain(
    "The customer's id on this channel is 5.",
  );
});

test("§6 a Telegram turn gives the agent the chat id", async () => {
  world = await createWorld();
  await world.start();
  world.telegram.push(987654, { text: "Hi" });
  expect(await firstSystemPrompt()).toContain(
    "The customer's id on this channel is 987654.",
  );
});
