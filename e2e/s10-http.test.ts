import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { rm } from "node:fs/promises";
import { join } from "node:path";

import { $ } from "bun";

import { readChat, startApp, tempDir, waitUntil } from "./support/app.ts";
import { messageEvent, sign } from "./support/fake-respondio.ts";
import {
  certificateFile,
  startFakeTlsGateway,
} from "./support/fake-tls-gateway.ts";
import { postOverHttp2 } from "./support/http2-client.ts";
import { createWorld, type World } from "./support/world.ts";

let world: World;
let buildDir: string;
let binary: string;
const gateways: { stop: () => Promise<unknown> }[] = [];

beforeAll(async () => {
  buildDir = await tempDir("gato-build-");
  binary = join(buildDir, "gato");
  await $`bun run build --outfile ${binary}`
    .cwd(join(import.meta.dir, ".."))
    .quiet();
}, 30_000);
afterAll(async () => rm(buildDir, { recursive: true }));
afterEach(async () => {
  await world.close();
  await Promise.all(gateways.splice(0).map((gateway) => gateway.stop()));
});

async function startWith(offers: "http2" | "http1.1") {
  const gateway = await startFakeTlsGateway(offers);
  gateways.push(gateway);
  const app = await startApp(
    {
      ...world.baseEnv,
      ...world.telegramEnv,
      OPENROUTER_BASE_URL: gateway.baseUrl,
      NODE_EXTRA_CA_CERTS: certificateFile,
    },
    { command: [binary], cwd: await tempDir("gato-cwd-") },
  );
  await app.stop();
  return { started: app.started, versions: gateway.versions };
}

test("§10 the harness build uses HTTP/2 with an HTTPS service that offers it", async () => {
  world = await createWorld();
  expect(await startWith("http2")).toEqual({
    started: true,
    versions: ["2.0"],
  });
});

test("§10 the harness build uses HTTP/1.1 with an HTTPS service that does not offer HTTP/2", async () => {
  world = await createWorld();
  expect(await startWith("http1.1")).toEqual({
    started: true,
    versions: ["1.1"],
  });
});

test("§10 the harness saves and answers a webhook that a proxy sends over cleartext HTTP/2", async () => {
  world = await createWorld();
  const app = await world.start({}, "respondio");
  const body = JSON.stringify(
    messageEvent({ contact: 5, traffic: "incoming", text: "Hello" }),
  );

  const status = await postOverHttp2(
    `${app.url}/respondio/main/webhook`,
    {
      "content-type": "application/json",
      "x-webhook-signature": sign(body, world.respondio.signingKey),
    },
    body,
  );

  expect(status).toBe(200);
  await waitUntil(() => world.respondio.sent[0], 5000, "a reply");
  const chat = await readChat(world.dataDir, "respondio-main", "5");
  expect(chat.filter((e) => e.tag === "customer").map((e) => e.text)).toEqual([
    "Hello",
  ]);
});
