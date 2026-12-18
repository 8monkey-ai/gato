import { afterEach, expect, test } from "bun:test";
import { join } from "node:path";

import {
  minutesAgo,
  readChat,
  stalled,
  waitUntil,
  writeChat,
} from "./support/app.ts";
import { contentText } from "./support/fake-openrouter.ts";
import { messageEvent, notify } from "./support/fake-respondio.ts";
import { createWorld, type World } from "./support/world.ts";

let world: World;
afterEach(async () => world.close());

const daysAgo = (days: number) => minutesAgo(days * 24 * 60);
const customer = (at: string, text: string) => `[${at}] customer\n  ${text}\n`;
const oldest = daysAgo(120);
const old = daysAgo(70);
const recent = daysAgo(2);
const historyFile = (at: string) => `history/${at.slice(0, 7)}.txt`;

const folder = () => join(world.dataDir, world.telegram.connectionId, "42");
const file = (name: string) => Bun.file(join(folder(), name));
const seen = () =>
  world.llm
    .mainRequests()
    .at(-1)!
    .messages.filter((m) => m.role !== "system")
    .map((m) => contentText(m.content));

async function startWith(
  files: Record<string, string>,
  env: Record<string, string> = {},
) {
  world = await createWorld();
  for (const [name, content] of Object.entries(files))
    await Bun.write(join(folder(), name), content);
  const app = await world.start(env);
  world.telegram.push(42, { text: "Hi" });
  await waitUntil(() => world.telegram.sent.length);
  await waitUntil(async () =>
    (await file("chat.txt").text()).includes("] turn "),
  );
  return app;
}

test("§4 a save moves the months before the latest 32 days from chat.txt into one history file for each month", async () => {
  await startWith(
    {
      "chat.txt": [
        customer(oldest, "Oldest question"),
        customer(old, "Old question"),
        customer(recent, "Recent question"),
      ].join("\n"),
    },
    { AGENT_RECENT_HISTORY: "false" },
  );

  expect(seen().slice(0, 3)).toEqual([
    "Oldest question",
    "Old question",
    "Recent question",
  ]);
  expect(await file(historyFile(oldest)).text()).toBe(
    customer(oldest, "Oldest question"),
  );
  expect(await file(historyFile(old)).text()).toBe(
    customer(old, "Old question"),
  );
  const live = await file("chat.txt").text();
  expect(live).toStartWith(customer(recent, "Recent question"));
  expect(live).not.toContain("Old");
  const record = await readChat(
    world.dataDir,
    world.telegram.connectionId,
    "42",
  );
  expect(record.map((e) => e.text).slice(0, 4)).toEqual([
    "Oldest question",
    "Old question",
    "Recent question",
    "Hi",
  ]);
});

const damagedHistory = {
  [historyFile(old)]: `${customer(old, "Old question")}\n[not a header\n`,
  "chat.txt": customer(recent, "Recent question"),
};

test("§4 with the recent-history limit, a turn reads no history file", async () => {
  const app = await startWith(damagedHistory);
  expect(seen()).toEqual(["Recent question", "Hi"]);
  expect(app.logs.map((l) => l.event)).not.toContain("record.damaged");
});

test("§4 with the recent-history limit switched off, a turn reads the history files", async () => {
  const app = await startWith(damagedHistory, {
    AGENT_RECENT_HISTORY: "false",
  });
  expect(seen()).toEqual(["Old question", "Recent question", "Hi"]);
  await app.waitForLog("record.damaged");
});

test("§4 with the recent-history limit switched off, a turn for a chat that the agent does not own reads no history file", async () => {
  world = await createWorld();
  const chat = join(world.dataDir, "respondio-main", "5");
  for (const [name, content] of Object.entries(damagedHistory))
    await Bun.write(join(chat, name), content);
  const app = await world.start({ AGENT_RECENT_HISTORY: "false" }, "respondio");
  world.respondio.assign("5", 3);
  await notify(
    app.url,
    "main",
    messageEvent({ contact: 5, traffic: "incoming", text: "Hi" }),
    world.respondio.signingKey,
  );
  await app.waitForLog("turn.not_agent_owned");
  await Bun.sleep(300);
  expect(app.logs.map((l) => l.event)).not.toContain("record.damaged");
});

test("§4 an entry that is in a history file and in chat.txt is used and kept once", async () => {
  await startWith(
    {
      [historyFile(old)]: customer(old, "Old question"),
      "chat.txt": [
        customer(old, "Old question"),
        customer(recent, "Recent question"),
      ].join("\n"),
    },
    { AGENT_RECENT_HISTORY: "false" },
  );
  expect(seen()).toEqual(["Old question", "Recent question", "Hi"]);
  expect(await file(historyFile(old)).text()).toBe(
    customer(old, "Old question"),
  );
  expect(await file("chat.txt").text()).not.toContain("Old question");
});

test("§1 a delayed message from before the latest 32 days goes into the history file of its month", async () => {
  await startWith({ "chat.txt": customer(recent, "Recent question") });
  const sent = Math.floor(Date.parse(old) / 1000);
  world.telegram.push(42, { text: "Delayed question" }, sent);
  await waitUntil(() => world.telegram.sent.length === 2);

  expect(await file(historyFile(old)).text()).toContain("  Delayed question");
  expect(await file("chat.txt").text()).not.toContain("Delayed question");
});

test("§8 a nudge check reads no history file", async () => {
  world = await createWorld();
  await Bun.write(join(folder(), historyFile(old)), "[not a header\n");
  await writeChat(
    world.dataDir,
    world.telegram.connectionId,
    "42",
    stalled(36, 30),
  );
  const app = await world.start({
    NUDGES_ENABLED: "true",
    NUDGES_CHECK_INTERVAL_SECONDS: "0.2",
  });
  await waitUntil(() => world.telegram.sent.length, 3000);
  expect(app.logs.map((l) => l.event)).not.toContain("record.damaged");
});
