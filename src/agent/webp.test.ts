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

// A black PBM bitmap is small for its pixel count.
function bitmap(width: number, height: number, size?: number) {
  const header = new TextEncoder().encode(`P4\n${width} ${height}\n`);
  const image = new Uint8Array(
    size ?? header.length + Math.ceil(width / 8) * height,
  );
  image.set(header);
  return image;
}

const dimensions = async (webp: Uint8Array) => {
  const { format, width, height } = await new Bun.Image(webp).metadata();
  return { format, width, height };
};

test("converts an image to WebP", async () => {
  expect(await dimensions(await toWebp(heic))).toEqual({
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

test("converts a 24 megapixel photo", async () => {
  expect(await dimensions(await toWebp(bitmap(5712, 4284)))).toEqual({
    format: "webp",
    width: 5712,
    height: 4284,
  });
}, 30_000);

test("fails for an image of 25 megapixels or more", async () => {
  await expect(toWebp(bitmap(5000, 5000))).rejects.toThrow();
});

test("converts only the first page of a file with more pages", async () => {
  const pages = Buffer.concat([bitmap(1, 1), bitmap(5000, 5000)]);

  expect(await dimensions(await toWebp(pages))).toEqual({
    format: "webp",
    width: 1,
    height: 1,
  });
});

test("converts a file of 20 MiB", async () => {
  expect(await dimensions(await toWebp(bitmap(1, 1, 20_971_520)))).toEqual({
    format: "webp",
    width: 1,
    height: 1,
  });
});

test("fails for a file larger than 20 MiB", async () => {
  await expect(toWebp(bitmap(1, 1, 20_971_521))).rejects.toThrow(
    "The image is larger than 20 MiB",
  );
});
