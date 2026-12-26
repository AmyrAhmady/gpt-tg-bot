import assert from "node:assert/strict";
import { test } from "node:test";
import { setImmediate } from "node:timers/promises";
import type { Message } from "grammy/types";
import { createBot } from "../src/bot.js";
import { MAX_IMAGE_BYTES } from "../src/telegram-io.js";

type Chat = Parameters<typeof createBot>[0]["chat"];
type Input = Parameters<Chat["reply"]>[1];
type Incoming = Pick<Message, "text" | "caption" | "photo" | "document">;

function fixture(answer: Chat["reply"] = async () => "OK") {
  const calls: [number, Input][] = [];
  const commands: [string, number][] = [];
  const sent: string[] = [];
  const bot = createBot({
    token: "123456:fake-token",
    allowedUserIds: new Set([1, 2]),
    chat: {
      async reply(id, input, loadImage) {
        calls.push([id, input]);
        return answer(id, input, loadImage);
      },
      async clear(id) { commands.push(["reset", id]); },
      async compact(id) { commands.push(["compact", id]); return true; },
    },
  });
  bot.botInfo = { id: 123456, is_bot: true, first_name: "Bot", username: "test_bot" } as typeof bot.botInfo;
  // Intercept every Telegram request, including typing indicators.
  bot.api.config.use(async (_prev, method, payload) => {
    if (method === "sendMessage" && "text" in payload) sent.push(payload.text);
    return { ok: true, result: true as never };
  });
  let seq = 0;
  async function send(id: number, content: Incoming, group = false) {
    const text = content.text;
    await bot.handleUpdate({
      update_id: ++seq,
      message: {
        message_id: seq, date: 1,
        from: { id, is_bot: false, first_name: "User" },
        chat: group ? { id: -1, type: "group", title: "Test" } : { id, type: "private", first_name: "User" },
        ...content,
        ...(text?.startsWith("/") ? { entities: [{ type: "bot_command", offset: 0, length: text.length }] } : {}),
      },
    }).catch(bot.errorHandler);
  }
  return { send, calls, commands, sent };
}

test("groups are ignored and unapproved users can get their own ID only", async () => {
  const { send, calls, commands, sent } = fixture();
  await send(1, { text: "Group message" }, true);
  assert.equal(sent.length, 0);
  await send(357, { text: "Hello" });
  await send(357, { text: "/compact" });
  await send(357, { text: "/reset" });
  const count = sent.length;
  await send(357, { text: "/id" });
  assert.equal(sent.length, count + 1);
  assert.match(sent[count]!, /357/);
  assert.deepEqual(calls, []);
  assert.deepEqual(commands, []);
});

test("commands act on the caller's history and never enter the prompt", async () => {
  const { send, commands, calls } = fixture();
  await send(1, { text: "/compact" });
  await send(2, { text: "/reset" });
  assert.deepEqual(commands, [["compact", 1], ["reset", 2]]);
  assert.deepEqual(calls, []);
});

test("text, largest valid photo and image documents reach chat with captions", async () => {
  const { send, calls } = fixture();
  await send(1, { text: "Hello" });
  await send(1, {
    caption: "Describe this",
    photo: [
      { file_id: "small", file_unique_id: "a", width: 40, height: 40 },
      { file_id: "large", file_unique_id: "b", width: 800, height: 800 },
      { file_id: "oversized", file_unique_id: "x", width: 1600, height: 1600, file_size: MAX_IMAGE_BYTES + 1 },
    ],
  });
  await send(2, {
    caption: "Read this",
    document: { file_id: "doc", file_unique_id: "c", mime_type: "image/png", file_name: "test.png" },
  });
  assert.deepEqual(calls, [
    [1, { text: "Hello" }],
    [1, { text: "Describe this", imageFileId: "large" }],
    [2, { text: "Read this", imageFileId: "doc" }],
  ]);
});

test("long replies are delivered in order within Telegram's limit", async () => {
  const reply = "🚀".repeat(5000);
  const { send, sent } = fixture(async () => reply);
  await send(1, { text: "Hello" });
  assert.ok(sent.every(part => part.length <= 4096));
  assert.equal(sent.join(""), reply);
});

test("errors do not expose private details in the logs or reply", async (t) => {
  const log = t.mock.method(console, "error", () => {});
  const { send, sent } = fixture(async () => { throw new Error("private-api-details"); });
  await send(1, { text: "Hello" });
  assert.ok(sent.length > 0);
  assert.doesNotMatch(sent.join(""), /private-api-details|fake-token/);
  assert.doesNotMatch(JSON.stringify(log.mock.calls), /private-api-details|fake-token/);
});

test("another user can chat while a user's second message waits for their first", async () => {
  const events: string[] = [];
  const { send } = fixture(async (_, { text }) => {
    events.push(text);
    if (text === "first") {
      await setImmediate();
      events.push("finished first");
    }
    return "OK";
  });
  await Promise.all([
    send(1, { text: "first" }),
    send(1, { text: "second" }),
    send(2, { text: "other" }),
  ]);
  assert.deepEqual(events, ["first", "other", "finished first", "second"]);
});
