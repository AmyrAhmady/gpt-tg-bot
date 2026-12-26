import type OpenAI from "openai";
import type { Response, ResponseOutputText } from "openai/resources/responses/responses";
import { citedText } from "./citations.js";
import { detectImageType, MAX_FILE_BYTES, readBytes } from "./telegram-io.js";

export type Artifact = {
  name: string;
  bytes: Buffer;
  kind: "image" | "document";
  delivery?: "photo" | "document";
};
export class OutputError extends Error {}

const MAX_FILES = 10;
const tooLarge = "A generated file exceeds 19 MiB. Please ask for a smaller file.";
const unavailable = "I couldn't retrieve the generated file. Please try again.";
const validId = (id: string) => typeof id === "string" && /^[\w-]+$/.test(id);

function safeName(filename: string): string {
  const base = filename.normalize("NFKC").split(/[\\/]/).at(-1) ?? "";
  const name = Array.from(base).slice(-100).join("")
    .replace(/[^\p{L}\p{M}\p{N} ._()-]/gu, "_").replace(/^[. ]+|[. ]+$/g, "");
  if (/^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i.test(name)) return "_" + name;
  return name || "attachment.bin";
}

function imageType(bytes: Buffer) {
  try {
    return detectImageType(bytes).split("/")[1];
  } catch {
    return undefined;
  }
}

function generatedImage(encoded: string, index: number): Artifact {
  if (Buffer.byteLength(encoded, "base64") > MAX_FILE_BYTES) throw new OutputError(tooLarge);
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(encoded) || encoded.length % 4 === 1) throw new OutputError(unavailable);
  const bytes = Buffer.from(encoded, "base64");
  const extension = imageType(bytes);
  if (!extension) throw new OutputError(unavailable);
  return { kind: "image", bytes, name: `image-${index}.${extension}` };
}

async function containerFile(client: OpenAI, file: ResponseOutputText.ContainerFileCitation): Promise<Artifact> {
  try {
    const result = await client.containers.files.content.retrieve(
      file.file_id, { container_id: file.container_id }, { signal: AbortSignal.timeout(45_000) },
    );
    const bytes = await readBytes(result, MAX_FILE_BYTES);
    return { bytes, name: safeName(file.filename), kind: imageType(bytes) ? "image" : "document" };
  } catch (error) {
    if (error instanceof RangeError) throw new OutputError(tooLarge);
    throw new OutputError(unavailable);
  }
}

// Each request uses a fresh auto container. Trust IDs from structured tool calls only.
export async function deliverOutputs(
  client: OpenAI,
  response: Response,
  send: (artifact: Artifact) => Promise<void>,
): Promise<string> {
  const containers = new Set(response.output.flatMap((item) =>
    item.type === "code_interpreter_call" && validId(item.container_id) ? [item.container_id] : []));
  try {
    if (response.status !== "completed") {
      throw new OutputError("The response was incomplete. Please try a smaller request.");
    }

    // Keep references only. Resolve each attachment after the last upload finishes.
    const files = new Map<string, ResponseOutputText.ContainerFileCitation | string>();
    const parts: string[] = [];
    for (const item of response.output) {
      if (item.type === "image_generation_call") {
        if (item.status !== "completed" || !item.result) throw new OutputError(unavailable);
        files.set(`image:${item.id}`, item.result);
      } else if (item.type === "message") {
        for (const part of item.content) {
          if (part.type !== "output_text") continue;
          parts.push(citedText(part));
          for (const file of part.annotations ?? []) {
            if (file.type !== "container_file_citation") continue;
            if (!containers.has(file.container_id) || !validId(file.file_id)) {
              throw new OutputError(unavailable);
            }
            files.set(`file:${file.container_id}:${file.file_id}`, file);
          }
        }
      }
    }
    if (files.size > MAX_FILES) throw new OutputError("Please request at most 10 files at a time.");

    const text = parts.join("")
      .replace(/!?\[[^\]\n]*\]\(\s*<?(?:sandbox:\/|\/mnt\/data\/)[^)\n]*\)/gi, "")
      .replace(/(?:sandbox:\/|\/mnt\/data\/)[^\s)\]]*/gi, "")
      .trim();
    if (!files.size && (!text || /sandbox:\/|\/mnt\/data\//i.test(response.output_text))) {
      throw new OutputError(unavailable);
    }
    let index = 0;
    for (const file of files.values()) {
      await send(typeof file === "string" ? generatedImage(file, ++index) : await containerFile(client, file));
    }
    return text;
  } finally {
    for (const id of containers) {
      await client.containers.delete(id, { timeout: 10_000, maxRetries: 0 }).catch(() => undefined);
    }
  }
}
