import { afterEach, expect, test } from "bun:test";

import { PDFDocument } from "@cantoo/pdf-lib";

import { readChat, waitUntil } from "./support/app.ts";
import {
  contentText,
  isPreparationCall,
  type LlmRequest,
} from "./support/fake-openrouter.ts";
import { createWorld, type World } from "./support/world.ts";

let world: World;
afterEach(async () => world.close());

const lastUser = (r: LlmRequest) =>
  r.messages.findLast((m) => m.role === "user")!;

async function pdf(
  passwords?: { userPassword: string },
  useObjectStreams = true,
) {
  const doc = await PDFDocument.create();
  doc.addPage().drawText("Net salary 1234");
  if (passwords) doc.encrypt({ ...passwords, ownerPassword: "owner" });
  return doc.save({ useObjectStreams });
}

async function sendPdf(bytes: Uint8Array, env: Record<string, string> = {}) {
  world = await createWorld();
  world.telegram.files.set("pdf-1", bytes);
  world.llm.respond((r) =>
    isPreparationCall(r) ? { text: "Net salary 1234" } : { text: "Thanks." },
  );
  await world.start(env);
  world.telegram.push(42, {
    caption: "My payslip",
    document: {
      file_id: "pdf-1",
      file_unique_id: "d1",
      file_name: "payslip.pdf",
      mime_type: "application/pdf",
    },
  });
  await waitUntil(() => world.telegram.sent.length);
}

const withPreparation = { DOCUMENT_PREPARATION_MODEL: "test/vision" };

test.each([
  ["a user password", "secret", true, "no", {}],
  ["a user password", "secret", true, "a", withPreparation],
  ["only an owner password", "", true, "no", {}],
  ["only an owner password", "", true, "a", withPreparation],
  ["a user password and a classic trailer", "secret", false, "no", {}],
  ["only an owner password and a classic trailer", "", false, "no", {}],
])(
  "§3 a PDF with %s goes to no model with %s preparation model, and a statement replaces it",
  async (_, userPassword, useObjectStreams, __, env) => {
    await sendPdf(await pdf({ userPassword }, useObjectStreams), env);

    expect(world.llm.requests.filter(isPreparationCall)).toHaveLength(0);
    expect(world.llm.mainRequests().map((r) => lastUser(r).content)).toEqual([
      [
        { type: "text", text: "My payslip" },
        {
          type: "text",
          text: '[document "payslip.pdf": the original content was replaced because the PDF is password-protected]',
        },
      ],
    ]);
    const record = await readChat(
      world.dataDir,
      world.telegram.connectionId,
      "42",
    );
    expect(record.find((e) => e.tag === "turn")?.meta.outcome).toBe(
      "completed",
    );
  },
);

test.each([
  ["without a password", () => pdf()],
  [
    "without a password and with a classic trailer",
    () => pdf(undefined, false),
  ],
  ["that cannot be examined", () => Promise.resolve(new Uint8Array([1, 2, 3]))],
])("§3 a PDF %s goes to the main call as a file", async (_, bytes) => {
  await sendPdf(await bytes());

  expect(contentText(lastUser(world.llm.requests[0]!).content)).toBe(
    "My payslip <file>",
  );
});
