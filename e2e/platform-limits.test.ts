import { afterEach, expect, test } from "bun:test";

import {
  minutesAgo,
  stalled,
  waitUntil,
  writeChat,
  writeRecentChats,
} from "./support/app.ts";
import { createWorld, type World } from "./support/world.ts";

let world: World;
afterEach(async () => world.close());

test("Platform limit: a chat folder that the harness did not save gets no nudge", async () => {
  world = await createWorld();
  const connection = world.telegram.connectionId;
  for (const contact of ["35", "36"])
    await writeChat(world.dataDir, connection, contact, stalled(36, 30));
  await writeRecentChats(world.dataDir, {
    [`${connection}/36`]: minutesAgo(0),
  });
  world.llm.respond(() => ({ text: "Still interested?" }));
  await world.start({
    NUDGES_ENABLED: "true",
    NUDGES_CHECK_INTERVAL_SECONDS: "0.2",
  });
  await waitUntil(() => world.telegram.sent.length, 3000);
  await Bun.sleep(400);
  expect(world.telegram.sent.map((s) => s.chat_id)).toEqual(["36"]);
});
