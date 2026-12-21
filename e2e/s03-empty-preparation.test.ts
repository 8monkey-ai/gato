import { afterEach, expect, test } from "bun:test";

import { readChat, waitUntil } from "./support/app.ts";
import {
  contentText,
  isPreparationCall,
  type LlmRequest,
} from "./support/fake-openrouter.ts";
import { createWorld, type World } from "./support/world.ts";

let world: World;
afterEach(async () => world.close());

const lastUser = (r: LlmRequest) =>
  r.messages.findLast((m) => m.role === "user")!;
const chat = () => readChat(world.dataDir, world.telegram.connectionId, "42");

async function start(env: Record<string, string>) {
  world = await createWorld();
  world.telegram.files.set(
    "photo-1",
    new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, 1, 2, 3]),
  );
  world.telegram.files.set("voice-1", new Uint8Array([79, 103, 103, 83]));
  world.llm.respond((r) =>
    isPreparationCall(r) ? { text: "\n" } : { text: "Nice." },
  );
  return world.start(env);
}

test("§3 an empty audio transcript is replaced with a no-content statement, saved, and reused", async () => {
  await start({ AUDIO_PREPARATION_MODEL: "test/audio" });
  world.llm.transcribe(() => ({ text: " " }));
  world.telegram.push(42, {
    voice: {
      file_id: "voice-1",
      file_unique_id: "v1",
      duration: 2,
      mime_type: "audio/ogg",
    },
  });
  await waitUntil(() => world.telegram.sent.length);
  world.telegram.push(42, { text: "Hello?" });
  await waitUntil(() => world.telegram.sent.length === 2);

  expect(world.llm.transcriptions).toHaveLength(1);
  const main = world.llm.mainRequests()[1]!;
  const first = main.messages.find((m) => m.role === "user")!;
  expect(contentText(first.content)).toBe(
    "[audio: the preparation model found no content in this attachment]",
  );
  const customer = (await chat()).find((e) => e.tag === "customer");
  expect(customer?.meta.attachments).toMatchObject([
    { kind: "audio", prepared: { model: "test/audio", text: "" } },
  ]);
});

test("§3 an empty image description is replaced with the same no-content statement", async () => {
  await start({ IMAGE_PREPARATION_MODEL: "test/vision" });
  world.telegram.push(42, {
    caption: "Look",
    photo: [{ file_id: "photo-1", file_unique_id: "p1", width: 9, height: 9 }],
  });
  await waitUntil(() => world.telegram.sent.length);

  expect(contentText(lastUser(world.llm.mainRequests()[0]!).content)).toBe(
    'Look [image "photo.jpg": the preparation model found no content in this attachment]',
  );
  expect((await chat()).find((e) => e.tag === "turn")?.meta.outcome).toBe(
    "completed",
  );
});
