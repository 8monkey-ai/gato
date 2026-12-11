import { expect, test } from "bun:test";

import {
  initializeImageMagick,
  MagickColors,
  MagickFormat,
  MagickImage,
} from "@imagemagick/magick-wasm";
import wasmPath from "@imagemagick/magick-wasm/magick.wasm" with { type: "file" };

import { stopImageWorker, toModelImage } from "./images.ts";

await initializeImageMagick(await Bun.file(wasmPath).bytes());

function bmp(size: number) {
  const picture = MagickImage.create(MagickColors.Red, size, size);
  try {
    return picture.write(MagickFormat.Bmp, (data) => new Uint8Array(data));
  } finally {
    picture.dispose();
  }
}

test("the main thread runs while an image converts", async () => {
  await toModelImage(bmp(4));
  const conversion = toModelImage(bmp(3000));
  await Bun.sleep(0);
  expect(Bun.peek.status(conversion)).toBe("pending");
  expect((await conversion).mime).toBe("image/jpeg");
});

test("a conversion that the worker does not finish keeps the original, and the next conversion works", async () => {
  const original = bmp(4);
  const stopped = toModelImage(original);
  stopImageWorker();
  expect(await stopped).toEqual({
    bytes: original,
    mime: "application/octet-stream",
  });
  expect((await toModelImage(bmp(4))).mime).toBe("image/jpeg");
});
