import assert from "node:assert/strict";
import { test } from "node:test";
import { setImmediate } from "node:timers/promises";
import { InputFile } from "grammy";
import type { Message } from "grammy/types";
import sharp from "sharp";
import { createBot } from "../src/bot.js";
import type { Media } from "../src/history.js";
import { MAX_IMAGE_BYTES } from "../src/telegram-io.js";

type Chat = Parameters<typeof createBot>[0]["chat"];
type Input = Parameters<Chat["reply"]>[1];
type Incoming = Partial<Pick<Message,
  "message_id" | "text" | "caption" | "photo" | "document" |
  "media_group_id" | "forward_origin" | "reply_to_message" | "quote"
>>;

function fixture(answer: Chat["reply"] = async () => "OK", lastFiles: Chat["lastFiles"] = async () => []) {
  const calls: [number, Input][] = [];
  const commands: [string, number][] = [];
  const sent: string[] = [];
  const documents: unknown[] = [];
  const photos: unknown[] = [];
  const bot = createBot({
    token: "123456:fake-token",
    allowedUserIds: new Set([1, 2]),
    chat: {
      async reply(id, input, io) {
        calls.push([id, input]);
        return answer(id, input, io);
      },
      lastFiles,
      async clear(id) { commands.push(["reset", id]); },
      async compact(id) { commands.push(["compact", id]); return true; },
    },
  });
  bot.botInfo = { id: 123456, is_bot: true, first_name: "Bot", username: "test_bot" } as typeof bot.botInfo;
  // Intercept every Telegram request, including typing indicators.
  bot.api.config.use(async (_prev, method, payload) => {
    if (method === "sendMessage" && "text" in payload) sent.push(payload.text);
    if (method === "sendPhoto" && "photo" in payload) {
      photos.push(payload.photo);
      const photo = [
        { file_id: "thumb", file_unique_id: "a", width: 48, height: 30 },
        { file_id: "largest", file_unique_id: "b", width: 128, height: 80 },
        { file_id: "medium", file_unique_id: "c", width: 96, height: 60 },
      ];
      return { ok: true, result: { photo } as never };
    }
    if (method === "sendDocument" && "document" in payload) {
      documents.push(payload.document);
      return { ok: true, result: { document: { file_id: "telegram-generated-id" } } as never };
    }
    return { ok: true, result: true as never };
  });
  let seq = 0;
  async function send(id: number, content: Incoming, group = false) {
    const command = content.text?.match(/^\/\S+/)?.[0];
    await bot.handleUpdate({
      update_id: ++seq,
      message: {
        message_id: seq, date: 1,
        from: { id, is_bot: false, first_name: "User" },
        chat: group ? { id: -1, type: "group", title: "Test" } : { id, type: "private", first_name: "User" },
        ...content,
        ...(command ? { entities: [{ type: "bot_command", offset: 0, length: command.length }] } : {}),
      },
    }).catch(bot.errorHandler);
  }
  return { send, calls, commands, sent, documents, photos };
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
    [1, { text: "Describe this", uploads: [{ kind: "image", fileId: "large" }] }],
    [2, { text: "Read this", uploads: [{ kind: "image", fileId: "doc", name: "test.png" }] }],
  ]);
});

test("a forwarded reset is conversation content and cannot clear history", async () => {
  const { send, calls, commands } = fixture();
  await send(1, {
    text: "/reset",
    forward_origin: { type: "hidden_user", date: 1, sender_user_name: "Another person" },
  });
  assert.deepEqual(commands, []);
  assert.deepEqual(calls, [[1, { text: "/reset", forwarded: true }]]);
});

test("replies include older photos, captions, text and the selected quote from this chat", async () => {
  const { send, calls } = fixture();
  const chat = { type: "private", id: 1, first_name: "User" } as const;
  // Telegram omits nested replies. grammY's ReplyMessage intersects incompatible optional types.
  const original = (message_id: number, content: Pick<Message, "text" | "caption" | "photo">) =>
    ({ message_id, date: 1, chat, ...content }) as NonNullable<Message["reply_to_message"]>;
  await send(1, {
    message_id: 50, text: "Which one?",
    reply_to_message: original(2, {
      caption: "My flowers",
      photo: [{ file_id: "old", file_unique_id: "a", width: 80, height: 80 }],
    }),
  });
  await send(1, {
    message_id: 51, text: "Explain",
    reply_to_message: original(3, { text: "My red rose" }),
    quote: { text: "red", position: 3 },
  });
  await send(2, {
    text: "Hello",
    reply_to_message: original(4, { text: "Other user's text" }),
  });
  assert.deepEqual(calls, [
    [1, { text: "Which one?", replyTo: { text: "My flowers", media: { kind: "image", fileId: "old" } } }],
    [1, { text: "Explain", replyTo: { text: "My red rose\nSelected quote: red" } }],
    [2, { text: "Hello" }],
  ]);
});

test("ten album photos form one ordered turn before an immediate /pdf 10", async () => {
  const { send, calls } = fixture();
  const uploads = Array.from({ length: 10 }, (_, i) => ({ kind: "image", fileId: "photo" + (i + 1) }));
  const album = uploads.map(({ fileId }, i) => ({
    message_id: i + 1, media_group_id: "album", caption: i === 0 ? "Notes" : "",
    photo: [{ file_id: fileId, file_unique_id: "uid-" + i, width: 80, height: 80 }],
  }));
  await Promise.all([...album.reverse().map(item => send(1, item)), send(1, { text: "/pdf 10" })]);
  assert.deepEqual(calls, [[1, { text: "Notes", uploads }], [1, { text: "/pdf 10" }]]);
});

test("/resend reuses the caller's Telegram file ID without regenerating the file", async () => {
  const files: Media[] = [];
  const { send, calls, documents } = fixture(async (_, __, io) => {
    const fileId = await io.send({ name: "notes.pdf", kind: "document", bytes: Buffer.from("notes") });
    files.push({ kind: "document", fileId });
    return "";
  }, async id => id === 1 ? files : []);
  await send(1, { text: "Make a PDF" });
  await send(2, { text: "/resend" });
  assert.equal(documents.length, 1);
  assert.ok(documents[0] instanceof InputFile);
  await send(1, { text: "/resend" });
  assert.deepEqual(documents.slice(1), ["telegram-generated-id"]);
  assert.equal(calls.length, 1);
});

function png() {
  return sharp({ create: { width: 128, height: 80, channels: 4, background: "blue" } }).png().toBuffer();
}

test("generated images default to photos and return the largest Telegram size's file ID", async () => {
  const bytes = await png();
  let fileId: string | undefined;
  const { send, photos, documents } = fixture(async (_, __, io) => {
    fileId = await io.send({ kind: "image", name: "blue.png", bytes });
    return "";
  });
  await send(1, { text: "Draw a blue rectangle" });
  assert.equal(photos.length, 1);
  assert.ok(photos[0] instanceof InputFile);
  assert.equal(fileId, "largest");
  assert.deepEqual(documents, []);
});

test("explicit image documents preserve the filename and exact original bytes", async () => {
  const original = await png();
  let fileId: string | undefined;
  const { send, photos, documents } = fixture(async (_, __, io) => {
    fileId = await io.send({ kind: "image", name: "blue.png", bytes: Buffer.from(original), delivery: "document" });
    return "";
  });
  await send(1, { text: "Send as a file" });
  assert.equal(documents.length, 1);
  assert.ok(documents[0] instanceof InputFile);
  assert.equal(documents[0].filename, "blue.png");
  assert.deepEqual(await documents[0].toRaw(), original);
  assert.equal(fileId, "telegram-generated-id");
  assert.deepEqual(photos, []);
});

test("/resend uses the original Telegram method for mixed files and legacy image documents", async () => {
  const { send, photos, documents, calls } = fixture(undefined, async () => [
    { kind: "image", fileId: "photo-id", delivery: "photo" },
    { kind: "document", fileId: "pdf-id" },
    { kind: "image", fileId: "png-id", delivery: "document" },
    { kind: "image", fileId: "legacy-id" },
  ]);
  await send(1, { text: "/resend" });
  assert.deepEqual(photos, ["photo-id"]);
  assert.deepEqual(documents, ["pdf-id", "png-id", "legacy-id"]);
  assert.deepEqual(calls, []);
});

test("long replies are delivered in order within Telegram's limit", async () => {
  const reply = "🚀".repeat(5000);
  const { send, sent } = fixture(async () => reply);
  await send(1, { text: "Hello" });
  assert.ok(sent.every(part => part.length <= 4096));
  assert.equal(sent.join(""), reply);
});

test("there is no separate /search command", async () => {
  const { send, calls, sent } = fixture();
  await send(1, { text: "/search test" });
  assert.equal(calls.length, 0);
  assert.match(sent[0]!, /unknown command/i);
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
