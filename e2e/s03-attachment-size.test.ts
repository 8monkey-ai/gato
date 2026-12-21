import { afterEach, expect, test } from "bun:test";
import { readdir } from "node:fs/promises";
import { join } from "node:path";

import { readChat, waitUntil, writeChat } from "./support/app.ts";
import { contentText } from "./support/fake-openrouter.ts";
import { createWorld, type World } from "./support/world.ts";

let world: World;
afterEach(async () => world.close());

const overLimit = () => new Uint8Array(20 * 1024 * 1024 + 1);

test("§3 a file larger than 20 MB is a failed retrieval that stays visible", async () => {
  world = await createWorld();
  world.llm.respond(() => ({ text: "Nice." }));
  world.telegram.files.set("big", overLimit());
  await world.start();
  world.telegram.push(42, {
    caption: "See this",
    photo: [{ file_id: "big", file_unique_id: "b", width: 1, height: 1 }],
  });
  await waitUntil(() => world.telegram.sent.length);

  const users = world.llm.requests[0]!.messages.filter(
    (m) => m.role === "user",
  );
  expect(contentText(users.at(-1)?.content)).toBe(
    'See this [image "photo.jpg": the file could not be retrieved]',
  );
  const [customer] = await readChat(
    world.dataDir,
    world.telegram.connectionId,
    "42",
  );
  const [image] = customer?.meta.attachments as { retrievalError: string }[];
  expect(image?.retrievalError).toBe(
    "The file could not be retrieved: The file is larger than 20 MB",
  );
  const folder = join(world.dataDir, world.telegram.connectionId, "42");
  expect(await readdir(join(folder, "attachments"))).toEqual([]);
});

test("§3 a stored file larger than 20 MB goes to no model, and the turn continues", async () => {
  world = await createWorld();
  world.llm.respond(() => ({ text: "Nice." }));
  const folder = join(world.dataDir, world.telegram.connectionId, "42");
  await writeChat(
    world.dataDir,
    world.telegram.connectionId,
    "42",
    `[${new Date(Date.now() - 60_000).toISOString()}] customer {"ref":"old-1","attachments":[{"kind":"document","source":"x","name":"big.pdf","file":"attachments/big.pdf"}]}
  Imported
`,
  );
  await Bun.write(join(folder, "attachments", "big.pdf"), overLimit());
  await world.start();
  world.telegram.push(42, { text: "Hi" });
  await waitUntil(() => world.telegram.sent.length);

  const users = world.llm
    .mainRequests()[0]!
    .messages.filter((m) => m.role === "user");
  expect(users.map((m) => contentText(m.content))).toEqual([
    'Imported [document "big.pdf": the file is too large to view]',
    "Hi",
  ]);
});
