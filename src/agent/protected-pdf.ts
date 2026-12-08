import { PDFDocument } from "@cantoo/pdf-lib";

export async function isPasswordProtected(pdf: Uint8Array) {
  try {
    return (await PDFDocument.load(pdf, { ignoreEncryption: true }))
      .isEncrypted;
  } catch {
    // SPECS.md §3: a PDF that cannot be examined follows the rules for other attachments.
    return false;
  }
}
