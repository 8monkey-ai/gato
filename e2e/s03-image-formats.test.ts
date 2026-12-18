import { afterEach, expect, test } from "bun:test";
import { readdir } from "node:fs/promises";
import { join } from "node:path";

import { waitUntil } from "./support/app.ts";
import {
  isPreparationCall,
  type LlmRequest,
} from "./support/fake-openrouter.ts";
import { createWorld, type World } from "./support/world.ts";

let world: World;
afterEach(async () => world.close());

const bmp =
  "Qk06AAAAAAAAADYAAAAoAAAAAQAAAAEAAAABABgAAAAAAAQAAAAAAAAAAAAAAAAAAAAAAAAAAAD/AA==";
const png =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGP4z8DwHwAFAAH/iZk9HQAAAABJRU5ErkJggg==";

const imageUrls = (r: LlmRequest) =>
  r.messages.flatMap((m) =>
    Array.isArray(m.content)
      ? (m.content as { type: string; image_url?: { url: string } }[])
          .filter((part) => part.type === "image_url")
          .map((part) => part.image_url?.url)
      : [],
  );

async function sendImage(
  base64: string,
  mime: string,
  env: Record<string, string> = {},
) {
  world = await createWorld();
  world.telegram.files.set("image-1", Buffer.from(base64, "base64"));
  world.llm.respond((r) =>
    isPreparationCall(r) ? { text: "A red dot." } : { text: "Thanks." },
  );
  await world.start(env);
  world.telegram.push(42, {
    document: {
      file_id: "image-1",
      file_unique_id: "i1",
      file_name: "scan",
      mime_type: mime,
    },
  });
  await waitUntil(() => world.telegram.sent.length);
}

async function storedFile() {
  const folder = join(
    world.dataDir,
    world.telegram.connectionId,
    "42",
    "attachments",
  );
  const [file] = await readdir(folder);
  return Buffer.from(await Bun.file(join(folder, file!)).bytes()).toString(
    "base64",
  );
}

test.each([
  ["the main call", {}, () => world.llm.mainRequests()],
  [
    "the preparation model",
    { IMAGE_PREPARATION_MODEL: "test/vision" },
    () => world.llm.requests.filter(isPreparationCall),
  ],
])(
  "§3 an image in another format than JPEG, PNG, GIF, or WebP goes to %s as WebP, and the original stays stored",
  async (_, env, calls) => {
    await sendImage(bmp, "image/bmp", env);

    const urls = calls().map(imageUrls);
    expect(urls.map((call) => call.map((url) => url?.split(",")[0]))).toEqual([
      ["data:image/webp;base64"],
    ]);
    expect(await storedFile()).toBe(bmp);
  },
);

test("§3 a PNG image goes to the model unchanged", async () => {
  await sendImage(png, "image/png");

  expect(world.llm.mainRequests().map(imageUrls)).toEqual([
    [`data:image/png;base64,${png}`],
  ]);
});
