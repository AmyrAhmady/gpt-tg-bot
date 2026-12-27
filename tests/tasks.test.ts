import assert from "node:assert/strict";
import { mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import OpenAI from "openai";
import type { ResponseCreateParamsNonStreaming } from "openai/resources/responses/responses";
import { PDFDocument } from "pdf-lib";
import sharp from "sharp";
import { Conversation, type MediaIO } from "../src/conversation.js";
import { FileHistoryStore, type Media } from "../src/history.js";
import type { Artifact } from "../src/outputs.js";
import { PdfError } from "../src/pdf.js";
import { pdfRequest, photoGroups, selectPhotos } from "../src/photo-request.js";

const photo = (n: number): Media => ({ kind: "image", fileId: `telegram-${n}` });
const message = { type: "message", content: [{ type: "output_text", text: "OK" }] };
const generated = {
  id: "image-output", type: "image_generation_call", status: "completed", result: "/9j/4A==",
};
const choice = (delivery: string) => ({
  type: "message", content: [{ type: "output_text", text: JSON.stringify({ delivery }) }],
});

async function fixture(t: TestContext, responses: object[][] = []) {
  const dir = await mkdtemp(join(tmpdir(), "gpt-tasks-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const requests: ResponseCreateParamsNonStreaming[] = [];
  const client = new OpenAI({
    apiKey: "test", baseURL: "https://example.invalid", maxRetries: 0, logLevel: "off",
    fetch: async (_url, init) => {
      requests.push(JSON.parse(String(init?.body)));
      const output = responses.shift();
      assert.ok(output, "unexpected model request");
      return Response.json({ object: "response", status: "completed", output });
    },
  });
  const image = await sharp({ create: { width: 30, height: 50, channels: 3, background: "blue" } }).png().toBuffer();
  const sent: Artifact[] = [];
  const loaded: string[] = [];
  const io: MediaIO = {
    async load(file) {
      loaded.push(file.fileId);
      if (file.kind === "document") return "data:application/pdf;base64,JVBERi0=";
      return `data:image/png;base64,${image.toString("base64")}`;
    },
    async send(file) {
      sent.push(file);
      return "out-" + sent.length;
    },
  };
  const restart = () => new Conversation(new FileHistoryStore(dir), client, "test-model");
  return { dir, restart, chat: restart(), requests, io, sent, loaded };
}

test("a forwarded album plus a plain-language PDF request uses no model or disk media", async (t) => {
  const { dir, restart, chat, requests, io, sent, loaded } = await fixture(t);
  const uploads = Array.from({ length: 10 }, (_, i) => photo(i));
  await chat.reply(1, { text: "", uploads, forwarded: true }, io);
  await chat.reply(1, { text: "let's create a PDF of these 10 images" }, io);
  assert.deepEqual(loaded, uploads.map((item) => item.fileId));
  assert.equal(requests.length, 0);
  assert.equal(sent.length, 1);
  assert.equal((await PDFDocument.load(sent[0]!.bytes)).getPageCount(), 10);
  assert.deepEqual(await restart().lastFiles(1), [{ fileId: "out-1", kind: "document", name: "photos.pdf" }]);
  assert.deepEqual(await restart().lastFiles(2), []);
  await assert.rejects(chat.reply(2, { text: "/pdf 10" }, io), PdfError);
  assert.deepEqual(await readdir(dir), ["1.json"]);
  assert.doesNotMatch(await readFile(join(dir, "1.json"), "utf8"), /%PDF|base64|data:image/);
});

test("photo selection respects album boundaries and rejects invalid commands", () => {
  const groups = [[photo(1)], [photo(2)], [photo(3)]];
  assert.deepEqual(selectPhotos(groups, 2), [photo(2), photo(3)]);
  assert.deepEqual(selectPhotos(groups, 0), [photo(3)]);
  assert.throws(() => selectPhotos([[photo(0)], [photo(1), photo(2)]], 3), PdfError);
  const document: Media = { kind: "document", fileId: "doc" };
  const earlier = { summary: "", turns: [{ user: "Photo", assistant: "OK", uploads: [photo(1)] }] };
  assert.deepEqual(photoGroups(earlier, { text: "/pdf", replyTo: { text: "", media: document } }), []);
  assert.deepEqual(photoGroups(earlier, { text: "/pdf", uploads: [document] }), []);
  for (const command of ["/pdf 00", "/pdf 11", "/pdf -3"]) assert.throws(() => pdfRequest(command), PdfError);
  assert.equal(pdfRequest("How do I make a PDF of 10 images?"), undefined);
});

test("a model can ask for a photo PDF by count without seeing Telegram IDs", async (t) => {
  const call = { type: "function_call", name: "combine_photos", arguments: '{"count":2}' };
  const { chat, requests, io, sent } = await fixture(t, [[call]]);
  await chat.reply(1, { text: "", uploads: [photo(1), photo(2)] }, io);
  await chat.reply(1, { text: "Une las dos fotos en un PDF" }, io);
  assert.ok(requests[0]?.tools?.some((tool) => tool.type === "function" && tool.name === call.name));
  assert.doesNotMatch(JSON.stringify(requests), /telegram-[12]/);
  assert.equal((await PDFDocument.load(sent[0]!.bytes)).getPageCount(), 2);
});

test("forwarded content has no tools and a Telegram reply can reopen an old document after reset", async (t) => {
  const { chat, requests, io, loaded } = await fixture(t, [[message], [message]]);
  await chat.reply(1, { text: "/pdf 10", uploads: [photo(5)], forwarded: true }, io);
  assert.equal(requests[0]?.tools, undefined);
  assert.match(JSON.stringify(requests[0]?.input), /Forwarded content/);
  await chat.clear(1);
  await chat.reply(1, {
    text: "Explain page 1",
    replyTo: { text: "Old report", media: { kind: "document", name: "old.pdf", fileId: "private-id" } },
  }, io);
  assert.deepEqual(loaded, ["telegram-5", "private-id"]);
  const input = JSON.stringify(requests[1]?.input);
  assert.match(input, /Old report/);
  assert.match(input, /data:application\/pdf;base64/);
  assert.doesNotMatch(input, /private-id|telegram-5/);
});

test("generated images can be revisited and partial delivery retains only successful IDs", async (t) => {
  const { chat, restart, io, requests, loaded } = await fixture(t, [
    [generated, { ...generated, id: "second" }], [choice("photo")], [message],
  ]);
  let deliveries = 0;
  await assert.rejects(chat.reply(1, { text: "Draw two images" }, {
    ...io,
    async send(file) {
      if (++deliveries > 1) throw new Error("Telegram unavailable");
      return io.send(file);
    },
  }));
  assert.deepEqual(requests[0]?.tools, [
    { type: "code_interpreter", container: { type: "auto" } }, { type: "image_generation" }, { type: "web_search" },
  ]);
  const resumed = restart();
  assert.deepEqual(await resumed.lastFiles(1), [{ kind: "image", name: "image-1.jpeg", fileId: "out-1", delivery: "photo" }]);
  await resumed.reply(1, { text: "Describe the colors." }, io);
  assert.deepEqual(loaded, ["out-1"]);
  assert.equal(requests.length, 3);
  assert.doesNotMatch(JSON.stringify(requests[2]), /out-1/);
  await resumed.clear(1);
  assert.deepEqual(await resumed.lastFiles(1), []);
});

test("one text-only delivery decision applies to all images and never enters history", async (t) => {
  const { dir, chat, io, requests, sent, restart } = await fixture(t, [
    [generated, { ...generated, id: "second" }], [choice("document")],
  ]);
  const text = "Necesito dos imágenes sin pérdida de calidad";
  assert.equal(await chat.reply(1, { text, uploads: [photo(7)] }, io), "");
  assert.equal(requests.length, 2);
  const decision = requests[1]!;
  assert.equal(decision.model, "test-model");
  assert.equal(decision.store, false);
  assert.equal(decision.tools, undefined);
  assert.equal(decision.text?.format?.type, "json_schema");
  assert.equal(JSON.parse(String(decision.input)).request, text);
  assert.doesNotMatch(JSON.stringify(decision), /telegram-7|data:image|base64/);
  assert.deepEqual(sent.map((item) => item.delivery), ["document", "document"]);
  assert.deepEqual(sent[0]!.bytes, Buffer.from(generated.result, "base64"));
  const outputs = await restart().lastFiles(1);
  assert.deepEqual(outputs.map((file) => file.delivery), ["document", "document"]);
  const stored = JSON.parse(await readFile(join(dir, "1.json"), "utf8"));
  assert.equal(stored.turns.length, 1);
  assert.equal(stored.turns[0].assistant, "Sent an attachment.");
});

test("a missing or invalid model preference defaults to an inline photo", async (t) => {
  const { chat, io, sent } = await fixture(t, [[generated], [choice("unknown")], [generated], [message]]);
  await chat.reply(1, { text: "A landscape" }, io);
  await chat.reply(1, { text: "A portrait" }, io);
  assert.deepEqual(sent.map((item) => item.delivery), ["photo", "photo"]);
});

test("a natural-language request can change a photo to a file without regenerating the image", async (t) => {
  const call = { type: "function_call", name: "resend_image", arguments: '{"delivery":"document"}' };
  const { chat, io, restart, sent, loaded, requests } = await fixture(t, [[generated], [choice("photo")], [call]]);
  await chat.reply(1, { text: "Draw a forest" }, io);
  const note = await restart().reply(1, { text: "Send me that as a file" }, io);
  assert.match(note, /compressed/);
  assert.deepEqual(loaded, ["out-1"]);
  assert.deepEqual(sent.map((item) => item.delivery), ["photo", "document"]);
  assert.equal(sent[1]?.name, "image.png");
  assert.equal(requests.length, 3);
  assert.ok(requests[2]?.tools?.some((tool) => tool.type === "function" && tool.name === "resend_image"));
  assert.deepEqual(await chat.lastFiles(1), [
    { fileId: "out-2", kind: "image", name: "image.png", delivery: "document" },
  ]);
});

test("a direct reply can request a particular existing image as a photo", async (t) => {
  const call = { type: "function_call", name: "resend_image", arguments: '{"delivery":"photo"}' };
  const { chat, io, sent, loaded } = await fixture(t, [[call]]);
  await chat.reply(1, {
    text: "Send this one as a regular photo",
    replyTo: { text: "", media: { ...photo(12), name: "old.png" } },
  }, io);
  assert.deepEqual(loaded, ["telegram-12"]);
  assert.equal(sent[0]?.delivery, "photo");
});
