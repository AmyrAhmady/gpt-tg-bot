import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import OpenAI from "openai";
import type { ResponseCreateParamsNonStreaming } from "openai/resources/responses/responses";
import { Conversation } from "../src/conversation.js";
import { FileHistoryStore, type Media } from "../src/history.js";

const imageUrl = "data:image/jpeg;base64,/9j/4A==";
const image = { load: async () => imageUrl, send: async () => "sent-file-id" };
const photo = (fileId: string): Media => ({ kind: "image", fileId });

async function fixture(t: TestContext, outputs: (string | null)[]) {
  const dir = await mkdtemp(join(tmpdir(), "gpt-chat-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const requests: ResponseCreateParamsNonStreaming[] = [];
  // The actual SDK serializes requests and parses the mocked HTTP responses.
  const client = new OpenAI({
    apiKey: "test-only",
    baseURL: "https://example.invalid/v1",
    maxRetries: 0,
    logLevel: "off",
    fetch: async (url, init) => {
      assert.equal(String(url), "https://example.invalid/v1/responses");
      assert.equal(init?.method, "POST");
      requests.push(JSON.parse(String(init?.body)));
      const text = outputs.shift();
      assert.notEqual(text, undefined, "unexpected API request");
      return Response.json({
        object: "response",
        status: text === null ? "incomplete" : "completed",
        output: [{ type: "message", content: [{ type: "output_text", text: text ?? "partial" }] }],
      });
    },
  });
  const store = new FileHistoryStore(dir);
  const chat = new Conversation(store, client);
  return { chat, store, requests };
}

test("short chats replay only the caller's turns, with no separate summary request", async (t) => {
  const { chat, requests } = await fixture(t, ["Hi!", "Hello!", "Yes.", "New chat"]);
  await chat.reply(1, { text: "Alice" }, image);
  await chat.reply(2, { text: "Bob" }, image);
  assert.equal(await chat.reply(1, { text: "Remember me?" }, image), "Yes.");
  await chat.clear(1);
  await chat.reply(1, { text: "Start again" }, image);
  assert.equal(requests.length, 4);
  assert.ok(requests.every((req) => req.model === "gpt-6.1-terra" && req.store === false));
  assert.ok(requests.every((req) => req.reasoning?.effort === "medium" && req.tool_choice === "auto"));
  assert.ok(requests.every((req) => req.tools?.some((tool) => tool.type === "web_search")));
  assert.deepEqual(requests[1]?.input, [{ role: "user", content: "Bob" }]);
  assert.deepEqual(requests[2]?.input, [
    { role: "user", content: "Alice" },
    { role: "assistant", content: "Hi!" },
    { role: "user", content: "Remember me?" },
  ]);
  assert.deepEqual(requests[3]?.input, [{ role: "user", content: "Start again" }]);
});

test("only an image ID persists, and the next two exchanges can reference the pixels", async (t) => {
  const { chat, requests, store } = await fixture(t, ["A sign", "Blue", "Yes", "Done"]);
  const downloads: string[] = [];
  const load = { ...image, load: async (media: Media) => { downloads.push(media.fileId); return imageUrl; } };
  await chat.reply(1, { text: "What is it?", uploads: [photo("telegram-id")] }, load);
  assert.equal(requests[0]?.model, "gpt-6.1-terra");
  assert.equal(requests[0]?.reasoning?.effort, "medium");
  assert.deepEqual(requests[0]?.input, [{ role: "user", content: [
    { type: "input_text", text: "What is it?" },
    { type: "input_image", image_url: imageUrl, detail: "auto" },
  ] }]);
  for (const text of ["Color?", "Are you sure?", "Thanks"]) {
    await chat.reply(1, { text }, load);
  }
  assert.deepEqual(downloads, Array(3).fill("telegram-id"));
  assert.ok(!JSON.stringify(requests).includes("telegram-id"));
  assert.ok(!JSON.stringify(requests[3]).includes(imageUrl));
  const history = await store.load(1);
  assert.equal(history.turns[0]?.uploads?.[0]?.fileId, "telegram-id");
  assert.ok(!JSON.stringify(history).includes(imageUrl));
});

test("an unavailable earlier image does not break chat, a missing new one fails before billing", async (t) => {
  const { chat, requests, store } = await fixture(t, ["Tree", "OK"]);
  await chat.reply(8, { text: "Describe", uploads: [photo("old")] }, image);
  const fail = { ...image, load: async () => { throw new Error("offline"); } };
  await assert.rejects(chat.reply(8, { text: "Another", uploads: [photo("new")] }, fail));
  await chat.reply(8, { text: "Thanks" }, fail);
  assert.equal(requests.length, 2);
  assert.match(JSON.stringify(requests[1]), /image unavailable/);
  assert.equal((await store.load(8)).turns.length, 2);
});

test("automatic compaction rolls the old summary forward and retains recent exchanges", async (t) => {
  const { chat, requests, store } = await fixture(t, ["Updated summary", "Answer"]);
  const turns = Array.from({ length: 40 }, (_, i) => ({ user: `u${i}`, assistant: `a${i}` }));
  await store.save(1, { summary: "Old summary", turns });
  await chat.reply(1, { text: "Next" }, image);
  assert.deepEqual(requests.map((req) => req.model), ["gpt-6-luna", "gpt-6.1-terra"]);
  assert.equal(requests[0]?.tools, undefined);
  assert.equal(requests[0]?.tool_choice, undefined);
  assert.equal(requests[1]?.tool_choice, "auto");
  const summaryRequest = JSON.parse(String(requests[0]?.input));
  assert.equal(summaryRequest.summary, "Old summary");
  assert.equal(summaryRequest.transcript.length, 34);
  assert.equal(summaryRequest.transcript.at(-1).assistant, "a33");
  assert.match(JSON.stringify(requests[1]?.input), /Updated summary/);
  assert.deepEqual(await store.load(1), {
    summary: "Updated summary",
    turns: [...turns.slice(-6), { user: "Next", assistant: "Answer" }],
  });
});

test("long text triggers compaction, but an incomplete result never replaces history", async (t) => {
  const { chat, requests, store } = await fixture(t, [null, "Summary", null]);
  const history = {
    summary: "",
    turns: Array.from({ length: 5 }, () => ({ user: "Hi", assistant: "x".repeat(7000) })),
  };
  await store.save(99, history);
  for (let attempt = 0; attempt < 2; attempt++) {
    await assert.rejects(chat.reply(99, { text: "New" }, image));
    assert.deepEqual(await store.load(99), history);
  }
  assert.equal(requests.length, 3);
});

test("manual compaction skips short chats and excludes file IDs from the transcript", async (t) => {
  const { chat, requests, store } = await fixture(t, ["Old exchange"]);
  assert.equal(await chat.compact(7), false);
  const first = { user: "Describe", assistant: "Dog", uploads: [photo("private-id")] };
  const last = { user: "What breed?", assistant: "Poodle" };
  await store.save(7, { summary: "", turns: [first] });
  assert.equal(await chat.compact(7), false);
  await store.save(7, { summary: "", turns: [first, last] });
  assert.equal(await chat.compact(7), true);
  assert.equal(requests.length, 1);
  assert.equal(requests[0]?.model, "gpt-6-luna");
  assert.equal(requests[0]?.tools, undefined);
  assert.ok(!JSON.stringify(requests).includes("private-id"));
  assert.deepEqual(await store.load(7), { summary: "Old exchange", turns: [last] });
});
