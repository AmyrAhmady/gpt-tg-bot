import assert from "node:assert/strict";
import { test } from "node:test";
import OpenAI from "openai";
import { deliverOutputs, OutputError, type Artifact } from "../src/outputs.js";

const call = { type: "code_interpreter_call", container_id: "cntr_1", status: "completed" };
const citation = {
  type: "container_file_citation", filename: "../../foo\\report.pdf",
  container_id: "cntr_1", file_id: "cfile_1",
};
const image = {
  id: "img_1", type: "image_generation_call", status: "completed", result: "/9j/4A==",
};
const message = (text: string, annotations: unknown[] = []) => ({
  type: "message", content: [{ type: "output_text", text, annotations }],
});

async function fixture(output: object[], body = () => new Response("%PDF-1.7"), status = "completed") {
  const requests: string[] = [];
  const client = new OpenAI({
    apiKey: "test-only", baseURL: "https://example.invalid/v1", maxRetries: 0, logLevel: "off",
    fetch: async (url, init) => {
      const path = new URL(String(url)).pathname;
      if (path === "/v1/responses") return Response.json({ object: "response", output, status });
      requests.push(`${init?.method} ${path}`);
      return init?.method === "GET" ? body() : new Response(null, { status: 204 });
    },
  });
  const result = await client.responses.create({ model: "test", input: "Test", store: false });
  const sent: Artifact[] = [];
  const deliver = (send = async (item: Artifact) => { sent.push(item); }) => deliverOutputs(client, result, send);
  return { deliver, requests, sent };
}

test("downloads cited outputs once and in order, sends raw bytes and cleans sandbox links", async () => {
  const { deliver, requests, sent } = await fixture([
    call, call, image, message("Done. [Report](sandbox:/mnt/data/report.pdf)", [citation, citation]),
  ]);
  assert.equal(await deliver(), "Done.");
  assert.deepEqual(sent, [
    { kind: "image", bytes: Buffer.from(image.result, "base64"), name: "image-1.jpeg" },
    { kind: "document", bytes: Buffer.from("%PDF-1.7"), name: "report.pdf" },
  ]);
  assert.deepEqual(requests, [
    "GET /v1/containers/cntr_1/files/cfile_1/content",
    "DELETE /v1/containers/cntr_1",
  ]);
});

test("a standalone image needs no text, and ordinary text needs no tool", async () => {
  const onlyImage = await fixture([image]);
  assert.equal(await onlyImage.deliver(), "");
  assert.equal(onlyImage.sent.length, 1);
  assert.deepEqual(onlyImage.requests, []);
  const plain = await fixture([message("Read https://example.com")]);
  assert.equal(await plain.deliver(), "Read https://example.com");
  assert.deepEqual(plain.requests, []);
});

test("web citations are applied within their own output part before attachment markup is removed", async () => {
  const url = "https://example.org/release";
  const { deliver, sent } = await fixture([
    { type: "web_search_call", status: "completed" }, call,
    message("[Report](sandbox:/mnt/data/report.pdf) ", [citation]),
    message("See [1]", [{ type: "url_citation", url, title: "Release", start_index: 4, end_index: 7 }]),
  ]);
  assert.equal(await deliver(), `See [example.org](${url})`);
  assert.equal(sent[0]?.name, "report.pdf");
});

test("untrusted citations, sandbox paths, malformed images and excess outputs never trigger downloads", async () => {
  for (const items of [
    [message("Report", [{ ...citation, container_id: "cntr_other" }])],
    [message("Report", [{ ...citation, file_id: "../secrets" }])],
    [message("Done. sandbox:/mnt/data/file.pdf")],
    [{ ...image, result: "https://example.invalid/image" }],
    Array.from({ length: 11 }, (_, i) => ({ ...image, id: String(i) })),
  ]) {
    const { deliver, requests, sent } = await fixture([call, ...items]);
    await assert.rejects(deliver(), OutputError);
    assert.deepEqual(requests, ["DELETE /v1/containers/cntr_1"]);
    assert.equal(sent.length, 0);
  }
});

test("aborts oversized and failed downloads without sending data or exposing provider errors", async () => {
  for (const body of [
    () => new Response("sensitive", { status: 403 }),
    () => new Response("sensitive", { headers: { "content-length": String(20 * 1024 * 1024) } }),
  ]) {
    const { deliver, requests, sent } = await fixture([call, message("Download", [citation])], body);
    await assert.rejects(deliver(), (error) => error instanceof OutputError && !error.message.includes("sensitive"));
    assert.equal(sent.length, 0);
    assert.equal(requests.at(-1), "DELETE /v1/containers/cntr_1");
  }
});

test("incomplete responses and failed Telegram uploads still release the container", async () => {
  const partial = await fixture([call, image], undefined, "incomplete");
  await assert.rejects(partial.deliver(), OutputError);
  assert.equal(partial.sent.length, 0);
  assert.deepEqual(partial.requests, ["DELETE /v1/containers/cntr_1"]);
  const failure = await fixture([call, image]);
  const error = new Error("Telegram failed");
  await assert.rejects(failure.deliver(async () => { throw error; }), error);
  assert.deepEqual(failure.requests, ["DELETE /v1/containers/cntr_1"]);
});
