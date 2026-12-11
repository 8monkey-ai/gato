import { afterEach, expect, test } from "bun:test";
import { rm } from "node:fs/promises";
import { join } from "node:path";

import { MagickFormat } from "@imagemagick/magick-wasm";

import {
  buildBinary,
  readChat,
  startApp,
  tempDir,
  waitUntil,
} from "./support/app.ts";
import {
  contentText,
  isPreparationCall,
  type LlmRequest,
} from "./support/fake-openrouter.ts";
import { heic, hex, image } from "./support/images.ts";
import { createWorld, type World } from "./support/world.ts";

let world: World;
afterEach(async () => world.close());

const unreadable =
  "[image: the original content was replaced because the image could not be read]";
const document = (mime: string) => ({
  document: { file_id: "file-1", file_unique_id: "f1", mime_type: mime },
});
const photo = {
  photo: [{ file_id: "file-1", file_unique_id: "f1", width: 4, height: 4 }],
};

const imageUrls = (r: LlmRequest) =>
  r.messages.flatMap((m) =>
    Array.isArray(m.content)
      ? (m.content as { type: string; image_url?: { url: string } }[])
          .filter((part) => part.type === "image_url")
          .map((part) => part.image_url?.url)
      : [],
  );
const dataUrl = (mime: string, bytes: Uint8Array) =>
  `data:${mime};base64,${Buffer.from(bytes).toString("base64")}`;
const chat = () => readChat(world.dataDir, world.telegram.connectionId, "42");

async function storedImage() {
  const customer = (await chat()).find((e) => e.tag === "customer");
  const [stored] = customer?.meta.attachments as {
    mime: string;
    file: string;
  }[];
  const path = join(world.dataDir, world.telegram.connectionId, "42");
  return {
    mime: stored?.mime,
    bytes: await Bun.file(join(path, stored?.file ?? "")).bytes(),
  };
}

async function send(
  bytes: Uint8Array,
  message: Record<string, unknown>,
  env = {},
) {
  world = await createWorld();
  world.telegram.files.set("file-1", bytes);
  await world.start(env);
  world.telegram.push(42, message);
  await waitUntil(() => world.telegram.sent.length);
  return storedImage();
}

test.each([
  ["HEIC", heic, "image/heic"],
  ["TIFF", image(MagickFormat.Tiff), "image/tiff"],
  ["BMP", image(MagickFormat.Bmp), "image/bmp"],
])(
  "§3 a %s image is converted to JPEG when it is stored",
  async (_, bytes, mime) => {
    const stored = await send(bytes, document(mime));

    expect(stored.mime).toBe("image/jpeg");
    expect(hex(stored.bytes, 3)).toBe("ffd8ff");
    expect(imageUrls(world.llm.mainRequests()[0]!)).toEqual([
      dataUrl("image/jpeg", stored.bytes),
    ]);
  },
);

test("§3 a PNG image that the channel labels as JPEG keeps its bytes and is stored as image/png", async () => {
  const png = image(MagickFormat.Png);
  const stored = await send(png, photo);

  expect(stored.mime).toBe("image/png");
  expect(hex(stored.bytes)).toBe(hex(png));
  expect(imageUrls(world.llm.mainRequests()[0]!)).toEqual([
    dataUrl("image/png", png),
  ]);
});

test("§3 a JPEG image keeps its bytes", async () => {
  const jpeg = image(MagickFormat.Jpeg);
  const stored = await send(jpeg, document("image/jpeg"));

  expect(stored.mime).toBe("image/jpeg");
  expect(hex(stored.bytes)).toBe(hex(jpeg));
});

test("§3 an image that cannot be read is replaced with a statement, and later turns continue", async () => {
  const stored = await send(
    new Uint8Array([1, 2, 3, 4]),
    document("image/jpeg"),
  );
  world.telegram.push(42, { text: "Hello?" });
  await waitUntil(() => world.telegram.sent.length === 2);

  expect([...stored.bytes]).toEqual([1, 2, 3, 4]);
  const requests = world.llm.mainRequests();
  expect(requests.flatMap(imageUrls)).toEqual([]);
  const users = requests[1]!.messages.filter((m) => m.role === "user");
  expect(users.map((m) => contentText(m.content))).toEqual([
    unreadable,
    "Hello?",
  ]);
  const outcomes = (await chat())
    .filter((e) => e.tag === "turn")
    .map((e) => e.meta.outcome);
  expect(outcomes).toEqual(["completed", "completed"]);
});

test("§3 an image that cannot be read goes to no preparation model", async () => {
  await send(new Uint8Array([1, 2, 3, 4]), document("image/jpeg"), {
    IMAGE_PREPARATION_MODEL: "test/vision",
  });

  expect(world.llm.requests.filter(isPreparationCall)).toEqual([]);
  const users = world.llm
    .mainRequests()[0]!
    .messages.filter((m) => m.role === "user");
  expect(users.map((m) => contentText(m.content))).toEqual([unreadable]);
});

test("§3 the harness build converts a HEIC image to JPEG", async () => {
  world = await createWorld();
  world.telegram.files.set("file-1", heic);
  const buildDir = await tempDir("gato-build-");
  const app = await startApp(
    { ...world.baseEnv, ...world.telegramEnv },
    { command: [await buildBinary(buildDir)], cwd: await tempDir("gato-cwd-") },
  );
  try {
    world.telegram.push(42, document("image/heic"));
    await waitUntil(() => world.telegram.sent.length);
    const stored = await storedImage();
    expect([stored.mime, hex(stored.bytes, 3)]).toEqual([
      "image/jpeg",
      "ffd8ff",
    ]);
  } finally {
    await app.stop();
    await rm(buildDir, { recursive: true });
  }
}, 30_000);
