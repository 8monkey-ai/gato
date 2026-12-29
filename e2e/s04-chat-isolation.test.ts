import { afterEach, expect, test } from "bun:test";
import { readdir } from "node:fs/promises";
import { join } from "node:path";

import { readChat, waitUntil } from "./support/app.ts";
import { contentText } from "./support/fake-openrouter.ts";
import { messageEvent, notify } from "./support/fake-respondio.ts";
import { createWorld, type World } from "./support/world.ts";

let world: World;
afterEach(async () => world.close());

test("§4 an attachment address of a local file is a failed retrieval, so a chat cannot get the files of another chat", async () => {
  world = await createWorld();
  world.llm.respond(() => ({ text: "Nice." }));
  const other = join(world.dataDir, "respondio-main", "6", "attachments");
  await Bun.write(join(other, "passport.png"), "other customer");
  const app = await world.start({}, "respondio");
  await notify(
    app.url,
    "main",
    messageEvent({
      contact: 5,
      traffic: "incoming",
      text: "See this",
      attachment: {
        type: "image",
        url: `file://${join(other, "passport.png")}`,
        fileName: "passport.png",
      },
    }),
    world.respondio.signingKey,
  );
  await waitUntil(() => world.respondio.sent.length);

  const users = world.llm
    .mainRequests()[0]!
    .messages.filter((m) => m.role === "user");
  expect(users.map((m) => contentText(m.content))).toEqual([
    'See this [image "passport.png": the file could not be retrieved]',
  ]);
  const [customer] = await readChat(world.dataDir, "respondio-main", "5");
  const [image] = customer?.meta.attachments as { retrievalError: string }[];
  expect(image?.retrievalError).toBe(
    "The file could not be retrieved: The address is not an HTTP or HTTPS URL",
  );
  const folder = join(world.dataDir, "respondio-main", "5", "attachments");
  expect(await readdir(folder).catch(() => [])).toEqual([]);
});
