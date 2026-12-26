import assert from "node:assert/strict";
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { FileHistoryStore } from "../src/history.js";

async function fixture(t: TestContext) {
  const root = await mkdtemp(join(tmpdir(), "mao-history-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const directory = join(root, "history");
  return { directory, store: new FileHistoryStore(directory) };
}

test("history survives restart, stays isolated, and can be reset repeatedly", async (t) => {
  const { directory, store } = await fixture(t);
  const empty = { summary: "", turns: [] };
  const alice = {
    summary: "Earlier topic",
    turns: [{ user: "What is this?", assistant: "🌊", imageFileId: "photo-42" }],
  };
  const bob = { summary: "", turns: [{ user: "Hi", assistant: "Hello" }] };
  const id = 4_294_967_297;
  assert.deepEqual(await store.load(id), empty);
  await store.clear(id);
  await Promise.all([store.save(id, alice), store.save(1, bob)]);

  const restarted = new FileHistoryStore(directory);
  assert.deepEqual(await restarted.load(id), alice);
  assert.deepEqual(await restarted.load(1), bob);
  await restarted.save(id, empty);
  assert.deepEqual(await store.load(id), empty);
  await restarted.clear(id);
  await restarted.clear(id);
  assert.deepEqual(await store.load(id), empty);
  assert.deepEqual(await store.load(1), bob);
  assert.deepEqual(await readdir(directory), ["1.json"]);
});

test("the persisted turn contains only the text and Telegram file ID", async (t) => {
  const { directory, store } = await fixture(t);
  const turn = { user: "Describe", assistant: "A tree", imageFileId: "file-id" };
  const withBuffer = { ...turn, image: Buffer.from("transient") };
  await store.save(7, { summary: "", turns: [withBuffer] });
  const raw = await readFile(join(directory, "7.json"), "utf8");
  assert.deepEqual(JSON.parse(raw), { summary: "", turns: [turn] });
});

test("malformed history is preserved and errors omit private text", async (t) => {
  const { directory, store } = await fixture(t);
  await mkdir(directory);
  const path = join(directory, "1.json");
  for (const raw of [
    "private text",
    "null",
    '{"turns":[]}',
    '{"summary":"","turns":{}}',
    '{"summary":"","turns":[null]}',
    '{"summary":"","turns":[{"user":"private text"}]}',
    '{"summary":"","turns":[{"user":"x","assistant":"y","imageFileId":32}]}',
  ]) {
    await writeFile(path, raw);
    await assert.rejects(store.load(1), { message: "Invalid conversation history." });
    assert.equal(await readFile(path, "utf8"), raw);
  }
});

test("user IDs must be positive safe integers for every operation", async (t) => {
  const { store } = await fixture(t);
  for (const id of [-1, 0, 0.1, NaN, Infinity, Number.MAX_SAFE_INTEGER + 1]) {
    await assert.rejects(store.load(id), /Invalid Telegram user ID/);
    await assert.rejects(store.save(id, { summary: "", turns: [] }), /Invalid Telegram user ID/);
    await assert.rejects(store.clear(id), /Invalid Telegram user ID/);
  }
});

test("a failed replacement cleans up the temporary file", async (t) => {
  const { directory, store } = await fixture(t);
  await mkdir(join(directory, "2.json"), { recursive: true });
  await assert.rejects(store.save(2, { summary: "", turns: [] }));
  assert.deepEqual(await readdir(directory), ["2.json"]);
});
