import { expect, test } from "bun:test";

import { PDFDocument } from "@cantoo/pdf-lib";

import { modelFile, ReplacedFileError } from "./model-file.ts";

test("converts an image in a format other than HEIC to WEBP", async () => {
  const png = Uint8Array.fromBase64(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGNoKsz4DwAFLwJbloIdDAAAAABJRU5ErkJggg==",
  );
  const file = await modelFile(
    "image",
    { kind: "image", source: "", mime: "image/bmp" },
    png,
  );
  expect(file.mediaType).toBe("image/webp");
  expect(await new Bun.Image(file.data).metadata()).toEqual({
    format: "webp",
    width: 1,
    height: 1,
  });
});

test("examines a document without a type as a PDF", async () => {
  const doc = await PDFDocument.create();
  doc.addPage();
  doc.encrypt({ userPassword: "", ownerPassword: "owner" });
  const file = modelFile(
    "document",
    { kind: "document", source: "" },
    await doc.save(),
  );
  await expect(file).rejects.toBeInstanceOf(ReplacedFileError);
});
