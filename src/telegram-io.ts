const MESSAGE_LIMIT = 4096;
const graphemes = new Intl.Segmenter(undefined, { granularity: "grapheme" });

export function splitReply(text: string): string[] {
  if (!text) return [];
  if (text.length <= MESSAGE_LIMIT) return [text];

  const segments = graphemes.segment(text);
  const parts: string[] = [];
  let start = 0;
  while (text.length - start > MESSAGE_LIMIT) {
    const window = text.slice(start, start + MESSAGE_LIMIT);
    const boundary = ["\n\n", "\n", " ", "\t"]
      .map((separator) => window.lastIndexOf(separator) + separator.length)
      .find((position) => position >= MESSAGE_LIMIT / 2);
    let end = segments.containing(start + (boundary ?? MESSAGE_LIMIT))!.index;
    if (end <= start) {
      // One grapheme exceeds Telegram's limit. Still keep surrogate pairs together.
      end = start + MESSAGE_LIMIT;
      if (/[\uDC00-\uDFFF]/.test(text.charAt(end))) end--;
    }
    parts.push(text.slice(start, end));
    start = end;
  }
  parts.push(text.slice(start));
  return parts;
}

export const MAX_IMAGE_BYTES = 8 * 1024 * 1024;
export const MAX_FILE_BYTES = 19 * 1024 * 1024;
const unavailable = "I couldn't download that attachment. Please send it again.";

export class ImageDownloadError extends Error {}

export function detectImageType(bytes: Buffer): string {
  const signature = bytes.toString("hex", 0, 8);
  if (signature.startsWith("ffd8ff")) return "image/jpeg";
  if (signature === "89504e470d0a1a0a") return "image/png";
  if (signature.startsWith("52494646") && bytes.toString("latin1", 8, 12) === "WEBP") {
    const chunk = bytes.toString("latin1", 12, 16);
    if (chunk === "VP8 " || chunk === "VP8L" ||
        (chunk === "VP8X" && bytes.length > 20 && !(bytes.readUInt8(20) & 2))) {
      return "image/webp";
    }
  }
  throw new ImageDownloadError("Please send a JPEG, PNG or non-animated WebP image.");
}

export async function readBytes(response: Response, maxBytes: number): Promise<Buffer> {
  const reader = response.body?.getReader();
  try {
    if (!response.ok || !reader) throw new Error("Download failed.");
    if (Number(response.headers.get("content-length")) > maxBytes) throw new RangeError();
    const chunks: Uint8Array[] = [];
    let size = 0;
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > maxBytes) throw new RangeError();
      chunks.push(value);
    }
    if (!size) throw new Error("Empty download.");
    return Buffer.concat(chunks, size);
  } finally {
    await reader?.cancel().catch(() => undefined);
  }
}

type TelegramFile = { file_path?: string; file_size?: number };

async function download(
  token: string,
  file: TelegramFile,
  limit: number,
  fetchImpl: typeof fetch,
): Promise<Buffer> {
  const path = file.file_path;
  if (!path || !/^(?:[\w-]+\/)*[\w-]+(?:\.[\w-]+)*$/.test(path) || !/^[\w:-]+$/.test(token)) {
    throw new ImageDownloadError(unavailable);
  }
  try {
    if ((file.file_size ?? 0) > limit) throw new RangeError();
    const response = await fetchImpl(`https://api.telegram.org/file/bot${token}/${path}`, {
      redirect: "error",
      signal: AbortSignal.timeout(30_000),
    });
    return await readBytes(response, limit);
  } catch (error) {
    // Network errors may include the bot token from the download URL.
    if (error instanceof RangeError) {
      throw new ImageDownloadError(`Please send a smaller file (${limit / 1024 / 1024} MiB maximum).`);
    }
    throw new ImageDownloadError(unavailable);
  }
}

export async function downloadImage(
  token: string, file: TelegramFile, fetchImpl = globalThis.fetch, limit = MAX_IMAGE_BYTES,
): Promise<string> {
  const bytes = await download(token, file, limit, fetchImpl);
  return `data:${detectImageType(bytes)};base64,${bytes.toString("base64")}`;
}

const documentTypes = new Map([
  ["pdf", "application/pdf"], ["txt", "text/plain"], ["md", "text/markdown"],
  ["csv", "text/csv"], ["tsv", "text/tsv"], ["json", "application/json"],
  ["docx", "application/vnd.openxmlformats-officedocument.wordprocessingml.document"],
  ["xlsx", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"],
  ["pptx", "application/vnd.openxmlformats-officedocument.presentationml.presentation"],
]);

export function documentType(name: string) {
  return documentTypes.get(name.split(".").pop()?.toLowerCase() ?? "");
}

export async function downloadDocument(token: string, file: TelegramFile, name: string) {
  const mime = documentType(name);
  if (!mime) throw new ImageDownloadError("Please send a PDF, text, spreadsheet or Office document.");
  const bytes = await download(token, file, MAX_FILE_BYTES, globalThis.fetch);
  return `data:${mime};base64,${bytes.toString("base64")}`;
}
