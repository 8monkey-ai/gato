import { expect, test } from "bun:test";

import { modelImage } from "./model-image.ts";

const bytes = (base64: string) =>
  Uint8Array.from(Buffer.from(base64, "base64"));
const bmp = bytes(
  "Qk06AAAAAAAAADYAAAAoAAAAAQAAAAEAAAABABgAAAAAAAQAAAAAAAAAAAAAAAAAAAAAAAAAAAD/AA==",
);
const png = bytes(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGP4z8DwHwAFAAH/iZk9HQAAAABJRU5ErkJggg==",
);
const gif = new TextEncoder().encode("GIF89a\x01\x00\x01\x00\x00\x00\x00;");

test("converts an image in another format to WebP", async () => {
  const image = await modelImage(bmp, "image/bmp");

  expect(image.mediaType).toBe("image/webp");
  expect(new TextDecoder().decode(image.data.slice(8, 12))).toBe("WEBP");
  expect(await new Bun.Image(image.data).metadata()).toMatchObject({
    width: 1,
    height: 1,
  });
});

test.each([
  ["PNG", png, "image/png"],
  ["GIF", gif, "image/gif"],
])("sends a %s image unchanged", async (_, data, mediaType) => {
  const image = await modelImage(data, "image/bmp");

  expect(image).toEqual({ data, mediaType });
});

test("names the format that the bytes have, not the declared type", async () => {
  expect((await modelImage(png, "image/jpeg")).mediaType).toBe("image/png");
});

test("sends an image that it cannot decode unchanged with the declared type", async () => {
  const data = new TextEncoder().encode("not an image");

  expect(await modelImage(data, "image/heic")).toEqual({
    data,
    mediaType: "image/heic",
  });
});
