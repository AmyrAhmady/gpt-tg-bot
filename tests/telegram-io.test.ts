import assert from "node:assert/strict";
import test from "node:test";
import {
  downloadImage,
  ImageDownloadError,
  MAX_IMAGE_BYTES,
  splitReply,
} from "../src/telegram-io.js";

test("reply chunks prefer paragraphs and words without discarding text", () => {
  const paragraph = "a".repeat(3000) + "\n\n";
  const words = "word ".repeat(819);
  assert.deepEqual(splitReply(""), []);
  assert.deepEqual(splitReply("a".repeat(4096)), ["a".repeat(4096)]);
  assert.deepEqual(splitReply(paragraph + words + "end"), [paragraph, words, "end"]);
});

test("hard splits keep emoji and their joiners together and always make progress", () => {
  for (const emoji of ["😄", "👩‍💻", "🇺🇸"]) {
    const text = emoji.repeat(5000);
    const parts = splitReply(text);
    assert.equal(parts.join(""), text);
    for (const part of parts) {
      assert.ok(part.length > 0 && part.length <= 4096);
      assert.equal(part.length % emoji.length, 0);
    }
  }
  const combining = "a" + "\u0301".repeat(5000);
  assert.equal(splitReply(combining).join(""), combining);
});

const token = "123:testtoken";
const file = { file_path: "photos/file_123.jpg" };

test("downloads Telegram files with a timeout, no redirects and MIME inferred from bytes", async () => {
  for (const [mime, hex] of [
    ["jpeg", "ffd8ffe0"],
    ["png", "89504e470d0a1a0a"],
    ["webp", "5249464600000000574542505650384c"],
  ] as const) {
    const bytes = Buffer.from(hex, "hex");
    const image = await downloadImage(token, file, async (url, options) => {
      assert.equal(url, `https://api.telegram.org/file/bot${token}/${file.file_path}`);
      assert.equal(options?.redirect, "error");
      assert.ok(options?.signal);
      return new Response(bytes);
    });
    assert.equal(image, `data:image/${mime};base64,${bytes.toString("base64")}`);
  }
});

test("rejects unsafe paths, missing paths and oversized files before fetching", async () => {
  let requests = 0;
  for (const invalid of [{}, { ...file, file_size: MAX_IMAGE_BYTES + 1 },
    { file_path: "../foo" }, { file_path: "https://example.com/image.jpg" }]) {
    await assert.rejects(downloadImage(token, invalid, async () => {
      requests++;
      return new Response();
    }), ImageDownloadError);
  }
  assert.equal(requests, 0);
});

test("stops oversized streams even without an accurate Content-Length", async () => {
  let cancelled = false;
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(new Uint8Array(MAX_IMAGE_BYTES));
      controller.enqueue(new Uint8Array(1));
    },
    cancel() { cancelled = true; },
  });
  await assert.rejects(downloadImage(token, file, async () => new Response(stream)), /8 MiB/);
  assert.ok(cancelled);
});

test("rejects unsupported images and never leaks the bot token from network errors", async () => {
  const animated = Buffer.from("524946460000000057454250565038580a00000002", "hex");
  for (const fetchImage of [
    async () => new Response(animated),
    async () => new Response("html"),
    async () => new Response(token, { status: 404 }),
    async () => { throw new Error(`request failed for bot${token}`); },
  ]) {
    await assert.rejects(downloadImage(token, file, fetchImage), (error) =>
      error instanceof ImageDownloadError && !String(error).includes(token));
  }
});
