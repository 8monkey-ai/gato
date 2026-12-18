// SPECS.md §3: every encrypted PDF names /Encrypt in the dictionary of its latest cross-reference section,
// and encryption never covers that dictionary. A PDF without a readable section cannot be examined.
export function isPasswordProtected(pdf: Uint8Array) {
  const bytes = Buffer.from(pdf.buffer, pdf.byteOffset, pdf.byteLength);
  const startxref = bytes.lastIndexOf("startxref");
  if (startxref < 0) return false;
  const offset = /^\s*(\d+)/.exec(
    bytes.toString("latin1", startxref + 9, startxref + 40),
  )?.[1];
  if (offset === undefined) return false;
  const section = Number(offset);
  const encrypt = bytes.indexOf("/Encrypt", section);
  return encrypt >= 0 && encrypt < bytes.indexOf("startxref", section);
}
