import assert from "node:assert/strict";
import { test } from "node:test";
import type { ResponseOutputText } from "openai/resources/responses/responses";
import { citedText, telegramReplies } from "../src/citations.js";

function part(before: string, marker: string, url: string): ResponseOutputText {
  return {
    type: "output_text",
    text: before + marker,
    annotations: [{
      type: "url_citation", url, title: "Source",
      start_index: Array.from(before).length,
      end_index: Array.from(before + marker).length,
    }],
  };
}

test("a search annotation becomes a clickable source, even after emoji and message splitting", () => {
  const url = "https://registry.npmjs.org/typescript/latest";
  const prefix = "Long text. ".repeat(371) + "\n\n📢 Latest version. ";
  const answer = citedText(part(prefix, `([registry.npmjs.org](${url}))`, url));
  const chunks = telegramReplies(answer);
  assert.equal(chunks.length, 2);
  assert.equal(chunks[0]?.entities.length, 0);
  const last = chunks[1]!;
  assert.equal(last.text, "📢 Latest version. [registry.npmjs.org]");
  assert.deepEqual(last.entities, [{
    type: "text_link", url, offset: "📢 Latest version. ".length, length: "[registry.npmjs.org]".length,
  }]);
  assert.ok(answer.includes(url));
});

test("handles markers and cited prose, and ignores non-web or misleading links", () => {
  const address = "https://example.org/a_(b)";
  const a = citedText(part("A claim", "[1]", address));
  const b = citedText(part("", "Another claim.", "https://example.net"));
  const [chunk] = telegramReplies(a + " " + b);
  assert.equal(chunk?.text, "A claim [example.org] Another claim. [example.net]");
  assert.deepEqual(chunk?.entities.map((link) => link.url), ["https://example.org/a_%28b%29", "https://example.net/"]);
  const ignored = citedText(part("[example.org](https://other.invalid) ", "[2]", "file:///test"));
  assert.deepEqual(telegramReplies(ignored), [{ text: ignored, entities: [] }]);
});

test("ordinary Telegram text is unchanged and no formatting mode is needed", () => {
  const text = "if (x < 3 && y > 1) { *hello* }";
  assert.deepEqual(telegramReplies(text), [{ text, entities: [] }]);
});
