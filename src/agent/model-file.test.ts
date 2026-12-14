import { expect, test } from "bun:test";

import { PDFDocument } from "@cantoo/pdf-lib";

import { modelFile, ReplacedFileError } from "./model-file.ts";

const bytes = new Uint8Array([1, 2, 3]);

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
