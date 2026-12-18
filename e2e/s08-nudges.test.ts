import { afterEach, expect, test } from "bun:test";
import { join } from "node:path";

import {
  minutesAgo,
  readChat,
  stalled,
  waitUntil,
  writeChat,
  writeRecentChats,
} from "./support/app.ts";
import { lastUserText, type LlmRequest } from "./support/fake-openrouter.ts";
import { createWorld, type World } from "./support/world.ts";

let world: World;
afterEach(async () => world.close());

const fast = { NUDGES_ENABLED: "true", NUDGES_CHECK_INTERVAL_SECONDS: "0.2" };
const isNudge = (request: LlmRequest) =>
  lastUserText(request).startsWith("(Automatic follow-up");
const nudgeRequests = () => world.llm.requests.filter(isNudge);

async function startWith(
  chats: Record<string, string>,
  env: Record<string, string> = {},
  channels: "telegram" | "respondio" = "telegram",
  prepareData = (_folder: string) => Promise.resolve(),
) {
  world = await createWorld();
  const connection =
    channels === "telegram" ? world.telegram.connectionId : "respondio-main";
  for (const [contact, text] of Object.entries(chats))
    await writeChat(world.dataDir, connection, contact, text);
  await writeRecentChats(
    world.dataDir,
    Object.fromEntries(
      Object.keys(chats).map((c) => [`${connection}/${c}`, minutesAgo(0)]),
    ),
  );
  await prepareData(join(world.dataDir, connection));
  world.llm.respond((request) =>
    isNudge(request) ? { text: "Still interested?" } : { text: "Hi." },
  );
  return world.start({ ...fast, ...env }, channels);
}

test("§8 defaults give no nudge at minute 34 after agent activity at minute 6, but one at minute 35", async () => {
  await startWith({ "34": stalled(34, 28), "35": stalled(35.2, 29.2) });
  await waitUntil(() => world.telegram.sent.length, 3000);
  await Bun.sleep(600);

  expect(world.telegram.sent.map((s) => [s.chat_id, s.text])).toEqual([
    ["35", "Still interested?"],
  ]);
  const chat = await readChat(world.dataDir, world.telegram.connectionId, "35");
  expect(chat.map((e) => e.tag)).toEqual([
    "customer",
    "agent",
    "note",
    "agent",
    "turn",
  ]);
  expect(chat[2]?.text).toBe("Nudge");
  expect(chat.at(-1)?.meta).toMatchObject({
    trigger: "nudge",
    outcome: "completed",
  });
});

test("§8 the nudge prompt is a private user-side trigger that is never recorded as customer input", async () => {
  await startWith({ "35": stalled(35.2, 29.2) });
  await waitUntil(() => world.telegram.sent.length, 3000);
  const [request] = nudgeRequests();
  expect(request!.messages.at(-1)?.role).toBe("user");
  const chat = await readChat(world.dataDir, world.telegram.connectionId, "35");
  expect(chat.filter((e) => e.tag === "customer")).toHaveLength(1);
});

test("§8 configured milestones are measured from the latest real customer message", async () => {
  world = await createWorld();
  // A late reply puts the one short milestone inside the nudge window that the reply opens.
  world.llm.respond((request) =>
    isNudge(request)
      ? { text: "Anything else?" }
      : { text: "Hello.", hangMs: 600 },
  );
  await world.start({ ...fast, NUDGES_MILESTONES_MINUTES: "0.02" });
  world.telegram.push(42, { text: "Hi" });

  await waitUntil(() => world.telegram.sent.length === 2, 4000);
  await Bun.sleep(600);
  expect(world.telegram.sent.map((s) => s.text)).toEqual([
    "Hello.",
    "Anything else?",
  ]);
});

test("§8 a failed nudge leaves an internal note, no error handoff, and is not repeated", async () => {
  const app = await startWith({ "5": stalled(36, 30) }, {}, "respondio");
  world.llm.respond(() => ({ status: 400 }));
  await app.waitForLog("turn.ended", () => true, 3000);
  await Bun.sleep(600);

  const chat = await readChat(world.dataDir, "respondio-main", "5");
  expect(chat.find((e) => e.tag === "turn")?.text).toStartWith(
    "Nudge failed: ",
  );
  expect(chat.filter((e) => e.tag === "note")).toHaveLength(1);
  expect(world.respondio.comments).toEqual([{ contact: "5", text: "Nudge" }]);
  expect(world.respondio.tags).toHaveLength(0);
});

test("§8 human-owned conversations and conversations without customer activity get no nudge", async () => {
  const operatorOnly = `[${minutesAgo(40)}] operator {"sender":"user:3"}\n  Hello?\n`;
  await startWith({ "5": stalled(36, 30), "6": operatorOnly }, {}, "respondio");
  world.respondio.assign("5", 3);
  await Bun.sleep(800);
  expect(world.llm.requests).toHaveLength(0);
});

test("§8 no nudges outside permitted hours or when switched off", async () => {
  const hour = (new Date().getUTCHours() + 2) % 24;
  const pad = (h: number) => String(h).padStart(2, "0");
  await startWith(
    { "35": stalled(36, 30) },
    { NUDGES_PERMITTED_HOURS: `${pad(hour)}:00-${pad((hour + 1) % 24)}:00` },
  );
  await Bun.sleep(600);
  expect(world.llm.requests).toHaveLength(0);
  await world.close();

  await startWith({ "35": stalled(36, 30) }, { NUDGES_ENABLED: "false" });
  await Bun.sleep(600);
  expect(world.llm.requests).toHaveLength(0);
});

test("§8 a chat whose latest activity is older than the longest milestone gets no nudge, and an untouched one is not read", async () => {
  const app = await startWith(
    {
      "1": stalled(800, 799),
      "2": `${stalled(800, 799)}\n[not a header\n`,
      "3": stalled(36, 30),
    },
    {},
    "telegram",
    async () => {
      const connection = world.telegram.connectionId;
      await writeRecentChats(world.dataDir, {
        [`${connection}/1`]: minutesAgo(0),
        [`${connection}/2`]: minutesAgo(799),
        [`${connection}/3`]: minutesAgo(0),
      });
    },
  );
  await waitUntil(() => world.telegram.sent.length, 3000);
  await Bun.sleep(400);

  expect(world.telegram.sent.map((s) => s.chat_id)).toEqual(["3"]);
  expect(app.logs.map((l) => l.event)).not.toContain("record.damaged");
});

test("§8 a chat that cannot be read does not stop the nudges of other chats", async () => {
  // The read must write the interrupted send back, and a file in place of the attachments folder makes that write fail.
  const interrupted = `${stalled(36, 30)}\n[${minutesAgo(29)}] agent {"delivery":"sending"}\n  Hello?\n`;
  const app = await startWith(
    { "1": interrupted, "2": stalled(36, 30) },
    {},
    "telegram",
    async (folder) => {
      await Bun.write(join(folder, "1", "attachments"), "");
    },
  );
  await waitUntil(() => world.telegram.sent.length, 3000);
  await app.waitForLog("nudge.failed", (l) => l.contact === "1");
  await Bun.sleep(400);

  expect(world.telegram.sent.map((s) => s.chat_id)).toEqual(["2"]);
  expect(app.logs.map((l) => l.event)).not.toContain("nudges.stopped");
});

test("§8 a restart does not repeat a committed attempt", async () => {
  const committed = `${stalled(36, 30)}\n[${minutesAgo(0.5)}] note {"author":"agent"}\n  Nudge\n`;
  await startWith({ "35": committed });
  await Bun.sleep(800);
  expect(world.llm.requests).toHaveLength(0);
});

test("§8 a restart keeps the chats that the harness saved, so a nudge still follows", async () => {
  world = await createWorld();
  world.llm.respond((request) =>
    isNudge(request) ? { text: "Still interested?" } : { text: "Hi." },
  );
  const env = { ...fast, NUDGES_MILESTONES_MINUTES: "0.05,10" };
  const first = await world.start(env);
  world.telegram.push(42, { text: "Hello" });
  await waitUntil(() => world.telegram.sent.length);
  await first.stop();

  const second = await world.start(env);
  await second.waitForLog("nudge.started", () => true, 6000);
  await waitUntil(() => world.telegram.sent.length === 2, 3000);
  expect(world.telegram.sent.map((s) => s.text)).toEqual([
    "Hi.",
    "Still interested?",
  ]);
  expect(first.logs.map((l) => l.event)).not.toContain("nudge.started");
}, 15_000);
