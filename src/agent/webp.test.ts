import { expect, test } from "bun:test";

import { createWebpConverter } from "./webp.ts";

const toWebp = createWebpConverter(
  new URL("./webp-worker.ts", import.meta.url),
);

const heic = Uint8Array.from(
  Buffer.from(
    "AAAAGGZ0eXBoZWljAAAAAG1pZjFoZWljAAABfG1ldGEAAAAAAAAAIWhkbHIAAAAAAAAAAHBpY3QAAAAAAAAAAAAAAAAAAAAAImlsb2MAAAAAREAAAQABAAAAAAGcAAEAAAAAAAAAJwAAACNpaW5mAAAAAAABAAAAFWluZmUCAAAAAAEAAGh2YzEAAAAADnBpdG0AAAAAAAEAAAD8aXBycAAAANxpcGNvAAAAdWh2Y0MBA3AAAACQAAAAAAAe8AD8/fj4AAAPA2AAAQAYQAEMAf//A3AAAAMAkAAAAwAAAwAeugJAYQABAClCAQEDcAAAAwCQAAADAAADAB6gIIEFluqumubgIaDAgAAADIAAAAMAhGIAAQAGRAHBc8GJAAAAE2NvbHJuY2x4AAEADQAGgAAAABRpc3BlAAAAAAAAAEAAAABAAAAAKGNsYXAAAAABAAAAAQAAAAEAAAAB////wQAAAAL////BAAAAAgAAABBwaXhpAAAAAAMICAgAAAAYaXBtYQAAAAAAAAABAAEFgQIDBYQAAAAvbWRhdAAAACMoAa8EEhOM4Pjpwmg/3VH8WpW0nvJ+0Ksr40mfd7EYkqn/oA==",
    "base64",
  ),
);

test("converts an image to WebP", async () => {
  const webp = await toWebp(heic);

  expect(await new Bun.Image(webp).metadata()).toMatchObject({
    format: "webp",
    width: 1,
    height: 1,
  });
});

test("fails for bytes that are not an image", async () => {
  await expect(
    toWebp(new TextEncoder().encode("not an image")),
  ).rejects.toThrow();
});
