import { afterEach, expect, test } from "bun:test";
import { join } from "node:path";

import { readChat, waitUntil } from "./support/app.ts";
import {
  contentText,
  isPreparationCall,
  type LlmRequest,
} from "./support/fake-openrouter.ts";
import { messageEvent, notify } from "./support/fake-respondio.ts";
import { createWorld, type World } from "./support/world.ts";

let world: World;
afterEach(async () => world.close());

const heic = await Bun.file(
  new URL("support/fixtures/photo.heic", import.meta.url),
).bytes();
const notAnImage = new Uint8Array([1, 2, 3]);

type ImagePart = { type: string; image_url?: { url: string } };

async function images(request: LlmRequest) {
  const urls = request.messages.flatMap((m) =>
    Array.isArray(m.content)
      ? (m.content as ImagePart[]).flatMap((part) =>
          part.image_url ? [part.image_url.url] : [],
        )
      : [],
  );
  return Promise.all(
    urls.map(async (url) => {
      const [, type, base64] = /^data:([^;]+);base64,(.*)$/.exec(url)!;
      const bytes = Uint8Array.fromBase64(base64!);
      return {
        type,
        bytes: [...bytes],
        decoded: await new Bun.Image(bytes).metadata().catch(() => undefined),
      };
    }),
  );
}

const asWebp = {
  type: "image/webp",
  decoded: { format: "webp", width: 8, height: 6 },
};

async function sendTelegramImage(
  bytes: Uint8Array,
  document: { mime_type: string; file_name: string },
  env: Record<string, string> = {},
) {
  world = await createWorld();
  world.telegram.files.set("image-1", bytes);
  world.llm.respond((r) =>
    isPreparationCall(r) ? { text: "A bridge at sunset." } : { text: "Nice." },
  );
  await world.start(env);
  world.telegram.push(42, {
    caption: "Look",
    document: { file_id: "image-1", file_unique_id: "i1", ...document },
  });
  const chat = () => readChat(world.dataDir, world.telegram.connectionId, "42");
  await waitUntil(async () => (await chat()).some((e) => e.tag === "turn"));
  return chat();
}

async function sendRespondioImage(
  bytes: Uint8Array,
  attachment: { fileName: string; mime?: string },
) {
  world = await createWorld();
  world.respondio.files.set("image", bytes);
  world.llm.respond(() => ({ text: "Nice." }));
  const app = await world.start({}, "respondio");
  await notify(
    app.url,
    "main",
    messageEvent({
      contact: 5,
      traffic: "incoming",
      attachment: {
        type: "image",
        url: world.respondio.fileUrl("image"),
        ...attachment,
      },
    }),
    world.respondio.signingKey,
  );
  await waitUntil(() => world.respondio.sent.length);
}

test("§3 a HEIC image goes to the main call as WEBP, and the original stays stored", async () => {
  const record = await sendTelegramImage(heic, {
    mime_type: "image/heic",
    file_name: "IMG_0001.HEIC",
  });

  expect(await images(world.llm.mainRequests()[0]!)).toMatchObject([asWebp]);
  const [attachment] = record.find((e) => e.tag === "customer")?.meta
    .attachments as { file: string; mime: string }[];
  expect(attachment?.mime).toBe("image/heic");
  const stored = join(
    world.dataDir,
    world.telegram.connectionId,
    "42",
    attachment!.file,
  );
  expect([...(await Bun.file(stored).bytes())]).toEqual([...heic]);
});

test("§3 a HEIC image goes to the image preparation model as WEBP", async () => {
  await sendTelegramImage(
    heic,
    { mime_type: "image/heic", file_name: "IMG_0001.HEIC" },
    { IMAGE_PREPARATION_MODEL: "test/vision" },
  );

  const preparation = world.llm.requests.filter(isPreparationCall);
  expect(await Promise.all(preparation.map(images))).toMatchObject([[asWebp]]);
  expect(await images(world.llm.mainRequests()[0]!)).toEqual([]);
});

test.each([
  ["image/jpeg", "image/jpeg"],
  ["image/png", "image/png"],
  ["image/gif", "image/gif"],
  ["image/webp", "image/webp"],
  ["IMAGE/PNG; name=scan.png", "image/png"],
])(
  "§3 an image given as %s goes to the model without conversion",
  async (mime, type) => {
    await sendTelegramImage(notAnImage, {
      mime_type: mime,
      file_name: "scan",
    });

    expect(await images(world.llm.mainRequests()[0]!)).toMatchObject([
      { type, bytes: [1, 2, 3] },
    ]);
  },
);

test.each([
  ["application/octet-stream", "IMG_0001.HEIC"],
  [undefined, "IMG_0001.heic"],
])(
  "§3 an image with the type %s and the name %s is converted by its file name extension",
  async (mime, fileName) => {
    await sendRespondioImage(heic, { fileName, ...(mime ? { mime } : {}) });

    expect(await images(world.llm.mainRequests()[0]!)).toMatchObject([asWebp]);
  },
);

test.each([
  ["application/octet-stream", "photo.JPG", "image/jpeg"],
  [undefined, "photo.png", "image/png"],
])(
  "§3 an image with the type %s and the name %s is not converted",
  async (mime, fileName, type) => {
    await sendRespondioImage(notAnImage, {
      fileName,
      ...(mime ? { mime } : {}),
    });

    expect(await images(world.llm.mainRequests()[0]!)).toMatchObject([
      { type, bytes: [1, 2, 3] },
    ]);
  },
);

test.each([
  ["no", {}],
  ["a", { IMAGE_PREPARATION_MODEL: "test/vision" }],
])(
  "§3 with %s preparation model, a statement replaces an image that cannot be converted, and the turn continues",
  async (_, env) => {
    const record = await sendTelegramImage(
      notAnImage,
      { mime_type: "image/heic", file_name: "IMG_0001.HEIC" },
      env,
    );

    expect(world.llm.requests.filter(isPreparationCall)).toHaveLength(0);
    const main = world.llm.mainRequests()[0]!;
    expect(
      contentText(main.messages.findLast((m) => m.role === "user")?.content),
    ).toBe(
      'Look [image "IMG_0001.HEIC": the original content was replaced because the image could not be read]',
    );
    expect(record.find((e) => e.tag === "turn")?.meta.outcome).toBe(
      "completed",
    );
  },
);
