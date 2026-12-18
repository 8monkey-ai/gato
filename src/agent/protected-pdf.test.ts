import { expect, test } from "bun:test";

import { isPasswordProtected } from "./protected-pdf.ts";

function pdf(body: string, section: string) {
  return new TextEncoder().encode(
    `${body}startxref\n${body.indexOf(section)}\n%%EOF\n`,
  );
}

const classic = (trailer: string) =>
  `%PDF-1.7\n1 0 obj\n<< /Type /Catalog >>\nendobj\nxref\n0 2\n0000000000 65535 f \n0000000009 00000 n \ntrailer\n<< /Size 2 /Root 1 0 R ${trailer}>>\n`;

const xrefStream = (dictionary: string) =>
  `%PDF-1.7\n1 0 obj\n<< /Type /Catalog >>\nendobj\n2 0 obj\n<< /Type /XRef /Size 3 /Root 1 0 R ${dictionary}/Length 3 >>\nstream\nabc\nendstream\nendobj\n`;

test.each([
  [
    "a classic trailer with /Encrypt",
    pdf(classic("/Encrypt 3 0 R "), "xref"),
    true,
  ],
  ["a classic trailer without /Encrypt", pdf(classic(""), "xref"), false],
  [
    "an xref stream with /Encrypt",
    pdf(xrefStream("/Encrypt 3 0 R "), "2 0 obj"),
    true,
  ],
  ["an xref stream without /Encrypt", pdf(xrefStream(""), "2 0 obj"), false],
])("finds %s", (_, bytes, expected) => {
  expect(isPasswordProtected(bytes)).toBe(expected);
});

test("reads the section that the last startxref names", () => {
  const linearized = `%PDF-1.7\nxref\n0 1\n0000000000 65535 f \ntrailer\n<< /Size 2 /Encrypt 3 0 R >>\nstartxref\n0\n%%EOF\n1 0 obj\n<< /Type /Catalog >>\nendobj\nxref\n0 2\n0000000000 65535 f \n0000000009 00000 n \ntrailer\n<< /Size 2 >>\n`;
  expect(isPasswordProtected(pdf(linearized, "xref"))).toBe(true);
});

test("ignores /Encrypt outside the latest section", () => {
  const body = `%PDF-1.7\n1 0 obj\n<< /Type /Catalog /Note /Encrypt >>\nendobj\nxref\n0 2\n0000000000 65535 f \n0000000009 00000 n \ntrailer\n<< /Size 2 /Root 1 0 R >>\n`;
  expect(isPasswordProtected(pdf(body, "xref"))).toBe(false);
});

test.each([
  ["no startxref", "%PDF-1.7\ntrailer\n<< /Encrypt 3 0 R >>\n"],
  [
    "no offset after startxref",
    "%PDF-1.7\ntrailer\n<< /Encrypt 3 0 R >>\nstartxref\n%%EOF",
  ],
  [
    "an offset past the end",
    "%PDF-1.7\ntrailer\n<< /Encrypt 3 0 R >>\nstartxref\n9999\n%%EOF",
  ],
])("treats a PDF with %s as one that cannot be examined", (_, text) => {
  expect(isPasswordProtected(new TextEncoder().encode(text))).toBe(false);
});
