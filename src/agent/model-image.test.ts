import { expect, test } from "bun:test";

import { modelImage } from "./model-image.ts";

const png = Uint8Array.from(
  Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGP4z8DwHwAFAAH/iZk9HQAAAABJRU5ErkJggg==",
    "base64",
  ),
);
const gif = new TextEncoder().encode("GIF89a\x01\x00\x01\x00\x00\x00\x00;");
const other = new TextEncoder().encode("an image in another format");
const webp = new TextEncoder().encode("RIFF....WEBP");

const toWebp = () => Promise.resolve(webp);
const cannotDecode = () => Promise.reject(new Error("no decoder"));

test("sends an image in another format as WebP", async () => {
  expect(await modelImage(other, "image/heic", toWebp)).toEqual({
    data: webp,
    mediaType: "image/webp",
  });
});

test.each([
  ["PNG", png, "image/png"],
  ["GIF", gif, "image/gif"],
])("sends a %s image unchanged", async (_, data, mediaType) => {
  expect(await modelImage(data, "image/bmp", cannotDecode)).toEqual({
    data,
    mediaType,
  });
});

test("names the format that the bytes have, not the declared type", async () => {
  expect((await modelImage(png, "image/jpeg", toWebp)).mediaType).toBe(
    "image/png",
  );
});

test("sends an image that it cannot convert unchanged with the declared type", async () => {
  expect(await modelImage(other, "image/heic", cannotDecode)).toEqual({
    data: other,
    mediaType: "image/heic",
  });
});
