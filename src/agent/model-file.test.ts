import { expect, test } from "bun:test";

import { PDFDocument } from "@cantoo/pdf-lib";

import { modelFile, ReplacedFileError } from "./model-file.ts";

const bytes = new Uint8Array([1, 2, 3]);

test("passes a model image format through with the type of the channel", async () => {
  const file = await modelFile(
    "image",
    { kind: "image", source: "", mime: "Image/GIF" },
    bytes,
  );
  expect([file.mediaType, [...file.data]]).toEqual(["image/gif", [1, 2, 3]]);
});

test("converts an image in another format to WEBP", async () => {
  const png = Uint8Array.fromBase64(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGNoKsz4DwAFLwJbloIdDAAAAABJRU5ErkJggg==",
  );
  const file = await modelFile(
    "image",
    { kind: "image", source: "", mime: "image/bmp", name: "a.png" },
    png,
  );
  expect(file.mediaType).toBe("image/webp");
  expect((await new Bun.Image(file.data).metadata()).format).toBe("webp");
});

test("refuses an image that it cannot convert", async () => {
  const file = modelFile(
    "image",
    { kind: "image", source: "", mime: "image/heic" },
    bytes,
  );
  await expect(file).rejects.toBeInstanceOf(ReplacedFileError);
});

test("removes type parameters and uses a default type for documents and audio", async () => {
  const audio = await modelFile(
    "audio",
    { kind: "audio", source: "", mime: "audio/ogg; codecs=opus" },
    bytes,
  );
  const document = await modelFile(
    "document",
    { kind: "document", source: "" },
    bytes,
  );
  expect([audio.mediaType, document.mediaType]).toEqual([
    "audio/ogg",
    "application/pdf",
  ]);
});

test("refuses a password-protected PDF", async () => {
  const doc = await PDFDocument.create();
  doc.addPage();
  doc.encrypt({ userPassword: "", ownerPassword: "owner" });
  const file = modelFile(
    "document",
    { kind: "document", source: "", mime: "application/pdf" },
    await doc.save(),
  );
  await expect(file).rejects.toBeInstanceOf(ReplacedFileError);
});
