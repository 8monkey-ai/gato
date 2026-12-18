import {
  afterEach,
  describe,
  expect,
  jest,
  type Mock,
  mock,
  spyOn,
  test,
} from "bun:test";
import { mkdir, mkdtemp, rmdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { type Conversation, ConversationStore } from "./store.ts";

afterEach(() => {
  jest.useRealTimers();
  mock.restore();
});

const temporaryRoot = () => mkdtemp(join(tmpdir(), "gato-store-"));
const minute = 60_000;
const openStore = (root: string) => ConversationStore.open(root, minute);
const ids = (conversations: Conversation[]) =>
  conversations.map((c) => c.id).sort();
const listFile = (root: string) => Bun.file(join(root, "recent-chats.json"));
const writeList = (root: string, list: Record<string, string>) =>
  Bun.write(join(root, "recent-chats.json"), JSON.stringify(list));
const listedIds = async (root: string) =>
  Object.keys((await listFile(root).json()) as object);
const events = (spy: Mock<(line: string) => void>) =>
  spy.mock.calls.map(([line]) => (JSON.parse(line) as { event: string }).event);
// Fake timers also stop Bun.sleep, so the test waits for file work with turns of the event loop.
async function turnsUntil(
  check: () => boolean | Promise<boolean>,
  turns = 1000,
) {
  for (let turn = 0; turn < turns; turn++) {
    if (await check()) return true;
    await new Promise((resolve) => setImmediate(resolve));
  }
  return false;
}
const saveNote = (conversation: Conversation) =>
  conversation.lock(async (edit) => {
    edit.add({
      kind: "note",
      author: "agent",
      at: new Date().toISOString(),
      text: "Hi",
    });
    await edit.save();
  });

describe("ConversationStore reads", () => {
  test("forgets a damaged chat when a later read finds it repaired", async () => {
    const root = await temporaryRoot();
    const file = join(root, "c/1/chat.txt");
    await Bun.write(file, "[not a header\n");
    const store = await openStore(root);
    expect((await store.get("c", "1").read()).damaged).toBe(true);
    expect(store.damagedCount).toBe(1);

    await Bun.write(file, "");
    await store.get("c", "1").read();
    expect(store.damagedCount).toBe(0);
  });
});

describe("ConversationStore recent chats", () => {
  test("gives the chats of a connection that the store saved", async () => {
    const store = await openStore(await temporaryRoot());
    await Promise.all([
      saveNote(store.get("c", "1")),
      saveNote(store.get("c2", "1")),
    ]);
    expect(ids(store.recentlyChanged("c"))).toEqual(["c/1"]);
  });

  test("gives no chat from the list file saved before the window or with an unsafe id", async () => {
    const root = await temporaryRoot();
    const now = new Date().toISOString();
    await writeList(root, {
      "c/1": now,
      "c/2": new Date(Date.now() - 2 * minute).toISOString(),
      "c/..": now,
      "c/3/4": now,
    });
    const store = await openStore(root);
    expect(ids(store.recentlyChanged("c"))).toEqual(["c/1"]);
  });

  test("gives no chat that the store did not save", async () => {
    const root = await temporaryRoot();
    await Bun.write(join(root, "c/1/chat.txt"), "");
    const store = await openStore(root);
    await store.get("c", "1").read();
    expect(store.recentlyChanged("c")).toEqual([]);
  });
});

describe("ConversationStore recent chats file", () => {
  test("keeps every chat of concurrent saves and writes, and the next store reads them", async () => {
    const root = await temporaryRoot();
    const first = await openStore(root);
    await Promise.all([
      ...["1", "2", "3", "4", "5"].map((id) => saveNote(first.get("c", id))),
      first.flush(),
    ]);
    await first.flush();

    const second = await openStore(root);
    expect(ids(second.recentlyChanged("c"))).toEqual([
      "c/1",
      "c/2",
      "c/3",
      "c/4",
      "c/5",
    ]);
  });

  test("drops chats saved before the window from the list file", async () => {
    const root = await temporaryRoot();
    await writeList(root, { "c/1": "2000-01-01T00:00:00.000Z" });
    const store = await openStore(root);
    await saveNote(store.get("c", "2"));
    await store.flush();
    expect(await listedIds(root)).toEqual(["c/2"]);
  });
});

describe("ConversationStore delayed recent chats file writes", () => {
  test("writes the list file 10 seconds after a save, without a flush", async () => {
    jest.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const root = await temporaryRoot();
    const store = await openStore(root);
    await saveNote(store.get("c", "1"));

    jest.advanceTimersByTime(9_999);
    expect(await turnsUntil(() => listFile(root).exists(), 50)).toBe(false);
    jest.advanceTimersByTime(1);
    expect(await turnsUntil(() => listFile(root).exists())).toBe(true);
    expect(await listedIds(root)).toEqual(["c/1"]);
  });

  test("writes the list file again 10 seconds after a failed write", async () => {
    jest.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const errors = spyOn(console, "error").mockImplementation(() => {});
    const root = await temporaryRoot();
    const store = await openStore(root);
    await mkdir(join(root, "recent-chats.json"));
    await saveNote(store.get("c", "1"));

    jest.advanceTimersByTime(10_000);
    expect(await turnsUntil(() => errors.mock.calls.length > 0)).toBe(true);
    expect(events(errors)).toEqual(["record.recent_chats_write_failed"]);
    await rmdir(join(root, "recent-chats.json"));
    jest.advanceTimersByTime(10_000);
    expect(await turnsUntil(() => listFile(root).exists())).toBe(true);
    expect(await listedIds(root)).toEqual(["c/1"]);
  });
});

describe("ConversationStore opening the recent chats file", () => {
  test("starts with no chat and no warning when the list file is missing", async () => {
    const warnings = spyOn(console, "warn").mockImplementation(() => {});
    const store = await openStore(await temporaryRoot());
    expect(store.recentlyChanged("c")).toEqual([]);
    expect(events(warnings)).toEqual([]);
  });

  test.each(['{"c/1":', '{"c/1":"yesterday"}', '["c/1"]'])(
    "gives no chat and one warning for the damaged list file %p, and saves still work",
    async (damaged) => {
      const warnings = spyOn(console, "warn").mockImplementation(() => {});
      const root = await temporaryRoot();
      await Bun.write(join(root, "recent-chats.json"), damaged);
      const store = await openStore(root);
      expect(store.recentlyChanged("c")).toEqual([]);
      expect(events(warnings)).toEqual(["record.recent_chats_unreadable"]);

      await saveNote(store.get("c", "2"));
      await store.flush();
      const next = await openStore(root);
      expect(ids(next.recentlyChanged("c"))).toEqual(["c/2"]);
    },
  );

  test("fails to open when the list file cannot be read", async () => {
    const root = await temporaryRoot();
    await mkdir(join(root, "recent-chats.json"));
    await expect(openStore(root)).rejects.toMatchObject({ code: "EISDIR" });
  });
});

describe("ConversationStore files", () => {
  test("stores attachments inside the chat folder", async () => {
    const chat = (await openStore(await temporaryRoot())).get("c", "1");
    const file = await chat.writeAttachment(
      new Uint8Array([1, 2]),
      "../../etc/passwd",
    );
    expect(file).toMatch(/^attachments\/[0-9a-f]{8}-passwd$/);
    expect([...(await chat.readAttachment(file))]).toEqual([1, 2]);
    expect(() => chat.readAttachment("../chat.txt")).toThrow();
  });

  test("rejects unsafe identifiers", async () => {
    const store = await openStore(await temporaryRoot());
    expect(() => store.get("c", "../x")).toThrow();
  });
});
