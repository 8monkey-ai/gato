import { afterEach, expect, test } from "bun:test";
import { readdir } from "node:fs/promises";
import { join } from "node:path";

import { readChat, stalled, waitUntil, writeChat } from "./support/app.ts";
import { messageEvent, notify, sign } from "./support/fake-respondio.ts";
import { createWorld, type World } from "./support/world.ts";

let world: World;
afterEach(async () => world.close());

test("§10 shutdown lets a running turn finish within the bound and refuses new work", async () => {
  world = await createWorld();
  world.llm.respond(() => ({ text: "Done in time.", hangMs: 600 }));
  const app = await world.start({}, "respondio");
  await notify(
    app.url,
    "main",
    messageEvent({ contact: 5, traffic: "incoming", text: "Hi" }),
    world.respondio.signingKey,
  );
  await waitUntil(() => world.llm.requests.length);
  app.proc.kill("SIGTERM");
  await Bun.sleep(100);

  const late = await notify(
    app.url,
    "main",
    messageEvent({ contact: 5, traffic: "incoming", text: "Late" }),
    world.respondio.signingKey,
  );
  expect(late.status).toBe(503);
  expect(await app.proc.exited).toBe(0);
  expect(world.respondio.sent.map((s) => s.message.text)).toEqual([
    "Done in time.",
  ]);
});

test("§10 work that passes the shutdown bound stops and stays recorded", async () => {
  world = await createWorld();
  world.llm.respond(() => ({ text: "Never sent.", hangMs: 5000 }));
  const app = await world.start({ SHUTDOWN_TIMEOUT_SECONDS: "0.3" });
  world.telegram.push(42, { text: "Hi" });
  await waitUntil(() => world.llm.requests.length);
  const stoppedAt = Date.now();
  await app.stop();

  expect(Date.now() - stoppedAt).toBeLessThan(2000);
  const chat = await readChat(world.dataDir, world.telegram.connectionId, "42");
  expect(chat.map((e) => [e.tag, e.meta.outcome])).toEqual([
    ["customer", undefined],
    ["turn", "superseded"],
  ]);
});

test("§10 during a deployment, two instances that write one chat at the same time do not damage its files", async () => {
  world = await createWorld();
  world.llm.respond(() => ({ text: "Hello." }));
  const env = { SHUTDOWN_TIMEOUT_SECONDS: "0.5", DELIVERY_PACING: "none" };
  const instances = await Promise.all([
    world.start(env, "respondio"),
    world.start(env, "respondio"),
  ]);
  const statuses = await Promise.all(
    Array.from({ length: 20 }, (_, i) =>
      notify(
        instances[i % 2]!.url,
        "main",
        messageEvent({ contact: 7, traffic: "incoming", text: `M${i}` }),
        world.respondio.signingKey,
      ).then((response) => response.status),
    ),
  );
  expect(statuses).toEqual(Array.from({ length: 20 }, () => 200));
  for (const instance of instances) instance.proc.kill("SIGTERM");
  expect(await Promise.all(instances.map((i) => i.proc.exited))).toEqual([
    0, 0,
  ]);

  const folder = join(world.dataDir, "respondio-main", "7");
  expect(
    (await readdir(folder)).filter((name) => name.endsWith(".tmp")),
  ).toEqual([]);
  const entries = await readChat(world.dataDir, "respondio-main", "7");
  expect(entries.filter((e) => e.tag === "damaged")).toEqual([]);
  expect(entries.some((e) => e.tag === "customer")).toBe(true);
});

test("§10 shutdown still answers a customer message whose attachment is downloading at SIGTERM", async () => {
  world = await createWorld();
  world.telegram.files.set("p", new Uint8Array([1, 2, 3]));
  world.telegram.delayFiles(500);
  world.llm.respond(() => ({ text: "Nice photo." }));
  const app = await world.start();
  world.telegram.push(42, {
    photo: [{ file_id: "p", file_unique_id: "p", width: 1, height: 1 }],
  });
  await app.waitForLog("message.recorded");
  app.proc.kill("SIGTERM");

  expect(await app.proc.exited).toBe(0);
  expect(world.telegram.sent.map((s) => s.text)).toEqual(["Nice photo."]);
});

test("§10 shutdown still answers a customer message that waits for an interrupted turn", async () => {
  world = await createWorld();
  let calls = 0;
  world.llm.respond(() => ({ text: ++calls === 1 ? "First." : "Second." }));
  world.respondio.setSendDelay(600);
  const app = await world.start({}, "respondio");
  const say = (text: string) =>
    notify(
      app.url,
      "main",
      messageEvent({ contact: 5, traffic: "incoming", text }),
      world.respondio.signingKey,
    );
  await say("Hi");
  await waitUntil(() => world.llm.requests.length);
  await Bun.sleep(200);
  await say("Are you there?");
  app.proc.kill("SIGTERM");

  expect(await app.proc.exited).toBe(0);
  expect(world.respondio.sent.map((s) => s.message.text)).toEqual([
    "First.",
    "Second.",
  ]);
});

test("§10 shutdown does not wait past its bound for an attachment download", async () => {
  world = await createWorld();
  world.telegram.files.set("p", new Uint8Array([1, 2, 3]));
  world.telegram.delayFiles(5000);
  const app = await world.start({ SHUTDOWN_TIMEOUT_SECONDS: "0.3" });
  world.telegram.push(42, {
    photo: [{ file_id: "p", file_unique_id: "p", width: 1, height: 1 }],
  });
  await app.waitForLog("message.recorded");
  const stoppedAt = Date.now();
  await app.stop();

  expect(Date.now() - stoppedAt).toBeLessThan(2000);
  const chat = await readChat(world.dataDir, world.telegram.connectionId, "42");
  expect(chat.map((e) => e.tag)).toEqual(["customer"]);
});

test("§10 a respond.io notification that is still arriving at SIGTERM gets 503, so respond.io sends it again", async () => {
  world = await createWorld();
  const app = await world.start({}, "respondio");
  const body = JSON.stringify(
    messageEvent({ contact: 5, traffic: "incoming", text: "Hi" }),
  );
  const stream = new TransformStream<Uint8Array, Uint8Array>();
  const writer = stream.writable.getWriter();
  const response = fetch(`${app.url}/respondio/main/webhook`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-webhook-signature": sign(body, world.respondio.signingKey),
    },
    body: stream.readable,
  });
  const bytes = new TextEncoder().encode(body);
  await writer.write(bytes.slice(0, 10));
  await Bun.sleep(100);
  app.proc.kill("SIGTERM");
  await app.waitForLog("harness.stopping");
  await Bun.sleep(100);
  await writer.write(bytes.slice(10));
  await writer.close();

  expect((await response).status).toBe(503);
  expect(await app.proc.exited).toBe(0);
  expect(await readChat(world.dataDir, "respondio-main", "5")).toEqual([]);
});

test("§10 a nudge check that runs at SIGTERM starts no more nudges", async () => {
  world = await createWorld();
  await writeChat(world.dataDir, "respondio-main", "5", stalled(36, 30));
  world.respondio.setLookupDelay(500);
  const app = await world.start(
    { NUDGES_ENABLED: "true", NUDGES_CHECK_INTERVAL_SECONDS: "0.2" },
    "respondio",
  );
  await waitUntil(() => world.respondio.lookups());
  app.proc.kill("SIGTERM");

  expect(await app.proc.exited).toBe(0);
  const chat = await readChat(world.dataDir, "respondio-main", "5");
  expect(chat.map((e) => e.tag)).toEqual(["customer", "agent"]);
  expect(world.respondio.comments).toEqual([]);
});

test("§10 at SIGTERM the Telegram adapter records no more updates of its batch, so the next instance gets them", async () => {
  world = await createWorld();
  world.llm.respond(() => ({ text: "Hello." }));
  world.telegram.delaySends(800);
  const old = await world.start();
  world.telegram.push(42, { text: "Hi" });
  await waitUntil(() => world.llm.requests.length);
  await Bun.sleep(200);
  world.telegram.push(42, { text: "A" });
  world.telegram.push(42, { text: "B" });
  await Bun.sleep(100);
  old.proc.kill("SIGTERM");
  expect(await old.proc.exited).toBe(0);

  const customers = async () =>
    (await readChat(world.dataDir, world.telegram.connectionId, "42"))
      .filter((e) => e.tag === "customer")
      .map((e) => e.text);
  expect(await customers()).toEqual(["Hi", "A"]);

  world.telegram.delaySends(0);
  await world.start();
  await waitUntil(async () => (await customers()).length === 3);
  expect(await customers()).toEqual(["Hi", "A", "B"]);
});
