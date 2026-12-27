import assert from "node:assert/strict";
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { FileHistoryStore, type History, type Media } from "../src/history.js";

async function fixture(t: TestContext) {
  const root = await mkdtemp(join(tmpdir(), "gpt-history-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const directory = join(root, "history");
  return { directory, store: new FileHistoryStore(directory) };
}

test("history survives restart, stays isolated, and can be reset repeatedly", async (t) => {
  const { directory, store } = await fixture(t);
  const empty = { summary: "", turns: [] };
  const alice: History = {
    summary: "Earlier topic",
    turns: [{ user: "What is this?", assistant: "🌊", uploads: [{ kind: "image", fileId: "photo-42" }] }],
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

test("uploads and outputs retain only Telegram metadata, including optional filenames", async (t) => {
  const { directory, store } = await fixture(t);
  const photo: Media = { kind: "image", fileId: "photo-id" };
  const document: Media = { kind: "document", fileId: "doc-id", name: "résumé.pdf" };
  const result: Media = { kind: "image", fileId: "result-id", name: "tree.png" };
  const text = { user: "Draw", assistant: "A tree" };
  const transient = { bytes: Buffer.from("transient"), url: "data:image/png;base64,abc" };
  const turn = {
    ...text, ...transient,
    uploads: [{ ...photo, ...transient }, document],
    outputs: [{ ...result, ...transient }],
  };
  const second = { user: "Continue", assistant: "OK", uploads: [] };
  const input = { summary: "", turns: [turn, second], ...transient };
  await store.save(7, input);
  const expected = {
    summary: "",
    turns: [{ ...text, uploads: [photo, document], outputs: [result] }, second],
  };
  const raw = await readFile(join(directory, "7.json"), "utf8");
  assert.deepEqual(JSON.parse(raw), expected);
  assert.deepEqual(await store.load(7), expected);
  assert.deepEqual(await readdir(directory), ["7.json"]);
});

test("delivery modes survive a round trip and legacy outputs stay unmarked", async (t) => {
  const { directory, store } = await fixture(t);
  const outputs: Media[] = [
    { kind: "image", fileId: "preview", delivery: "photo" },
    { kind: "image", fileId: "original", delivery: "document", name: "original.png" },
    { kind: "document", fileId: "report", delivery: "document" },
    { kind: "image", fileId: "legacy" },
  ];
  const history = { summary: "", turns: [{ user: "Draw", assistant: "Done", outputs }] };
  await store.save(3, history);
  assert.deepEqual(await new FileHistoryStore(directory).load(3), history);
  assert.deepEqual(JSON.parse(await readFile(join(directory, "3.json"), "utf8")), history);
});

test("legacy photo references migrate to uploads without changing the transcript", async (t) => {
  const { directory, store } = await fixture(t);
  await mkdir(directory);
  const path = join(directory, "4.json");
  const text = { user: "Describe", assistant: "A tree" };
  const legacy = { summary: "Nature", turns: [{ ...text, imageFileId: "photo-id" }] };
  await writeFile(path, JSON.stringify(legacy));
  const history = await store.load(4);
  assert.deepEqual(history, {
    summary: "Nature",
    turns: [{ ...text, uploads: [{ kind: "image", fileId: "photo-id" }] }],
  });
  await store.save(4, history);
  assert.deepEqual(JSON.parse(await readFile(path, "utf8")), history);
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
    ...[
      { uploads: null },
      { uploads: [null] },
      { uploads: [{ kind: "audio", fileId: "x" }] },
      { uploads: [{ kind: "image", fileId: " " }] },
      { uploads: [{ kind: "image", fileId: "data:image/png;base64,abc" }] },
      { outputs: [{ kind: "document", fileId: 1 }] },
      { outputs: [{ kind: "document", fileId: "x", name: false }] },
      { outputs: [{ kind: "document", fileId: "x", delivery: "photo" }] },
      { outputs: [{ kind: "image", fileId: "x", delivery: "video" }] },
      { uploads: [{ kind: "image", fileId: "x", delivery: null }] },
      { uploads: [], imageFileId: "conflicting" },
    ].map((extra) => JSON.stringify({ summary: "", turns: [{ user: "x", assistant: "y", ...extra }] })),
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
