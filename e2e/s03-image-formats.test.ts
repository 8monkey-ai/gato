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

const images = {
  HEIC: "AAAAGGZ0eXBoZWljAAAAAG1pZjFoZWljAAABfG1ldGEAAAAAAAAAIWhkbHIAAAAAAAAAAHBpY3QAAAAAAAAAAAAAAAAAAAAAImlsb2MAAAAAREAAAQABAAAAAAGcAAEAAAAAAAAAJwAAACNpaW5mAAAAAAABAAAAFWluZmUCAAAAAAEAAGh2YzEAAAAADnBpdG0AAAAAAAEAAAD8aXBycAAAANxpcGNvAAAAdWh2Y0MBA3AAAACQAAAAAAAe8AD8/fj4AAAPA2AAAQAYQAEMAf//A3AAAAMAkAAAAwAAAwAeugJAYQABAClCAQEDcAAAAwCQAAADAAADAB6gIIEFluqumubgIaDAgAAADIAAAAMAhGIAAQAGRAHBc8GJAAAAE2NvbHJuY2x4AAEADQAGgAAAABRpc3BlAAAAAAAAAEAAAABAAAAAKGNsYXAAAAABAAAAAQAAAAEAAAAB////wQAAAAL////BAAAAAgAAABBwaXhpAAAAAAMICAgAAAAYaXBtYQAAAAAAAAABAAEFgQIDBYQAAAAvbWRhdAAAACMoAa8EEhOM4Pjpwmg/3VH8WpW0nvJ+0Ksr40mfd7EYkqn/oA==",
  TIFF: "SUkqAAgAAAAKAAABBAABAAAAAQAAAAEBBAABAAAAAQAAAAIBAwADAAAAhgAAAAMBAwABAAAAAQAAAAYBAwABAAAAAgAAABEBBAABAAAAjAAAABUBAwABAAAAAwAAABYBBAABAAAAAQAAABcBBAABAAAAAwAAABwBAwABAAAAAQAAAAAAAAAIAAgACAD/AAA=",
  AVIF: "AAAAHGZ0eXBhdmlmAAAAAG1pZjFhdmlmbWlhZgAAANZtZXRhAAAAAAAAACFoZGxyAAAAAAAAAABwaWN0AAAAAAAAAAAAAAAAAAAAACJpbG9jAAAAAERAAAEAAQAAAAAA+gABAAAAAAAAACgAAAAjaWluZgAAAAAAAQAAABVpbmZlAgAAAAABAABhdjAxAAAAAA5waXRtAAAAAAABAAAAVmlwcnAAAAA4aXBjbwAAAAxhdjFDgQAMAAAAABRpc3BlAAAAAAAAAAEAAAABAAAAEHBpeGkAAAAAAwgICAAAABZpcG1hAAAAAAAAAAEAAQOBAgMAAAAwbWRhdBIACggYAAaICGg0IDIaGUeHhiGHnnnmgAAAkEDJHGFLi9GPUUVOpKA=",
  BMP: "Qk06AAAAAAAAADYAAAAoAAAAAQAAAAEAAAABABgAAAAAAAQAAAAAAAAAAAAAAAAAAAAAAAAAAAD/AA==",
};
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

async function sentImage(calls: () => LlmRequest[]) {
  const [url] = calls().flatMap(imageUrls);
  const [header, data] = url!.split(",");
  return {
    header,
    metadata: await new Bun.Image(Buffer.from(data!, "base64")).metadata(),
  };
}

test.each(Object.entries(images))(
  "§3 an image in the %s format goes to the main call as WebP, and the original stays stored",
  async (format, image) => {
    await sendImage(image, `image/${format.toLowerCase()}`);

    expect(await sentImage(() => world.llm.mainRequests())).toMatchObject({
      header: "data:image/webp;base64",
      metadata: { format: "webp", width: 1, height: 1 },
    });
    expect(await storedFile()).toBe(image);
  },
);

test("§3 an image in another format goes to the preparation model as WebP", async () => {
  await sendImage(images.HEIC, "image/heic", {
    IMAGE_PREPARATION_MODEL: "test/vision",
  });

  expect(
    await sentImage(() => world.llm.requests.filter(isPreparationCall)),
  ).toMatchObject({
    header: "data:image/webp;base64",
    metadata: { format: "webp", width: 1, height: 1 },
  });
  expect(world.llm.mainRequests().flatMap(imageUrls)).toEqual([]);
  expect(await storedFile()).toBe(images.HEIC);
});

test("§3 a PNG image goes to the model unchanged", async () => {
  await sendImage(png, "image/png");

  expect(world.llm.mainRequests().map(imageUrls)).toEqual([
    [`data:image/png;base64,${png}`],
  ]);
});
