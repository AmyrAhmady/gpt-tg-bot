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
const tooLarge = "Please send a smaller image (8 MiB maximum).";
const unavailable = "I couldn't download that image. Please send it again.";

export class ImageDownloadError extends Error {}

function detectImageType(bytes: Buffer): string {
  const signature = bytes.toString("hex", 0, 8);
  if (signature.startsWith("ffd8ff")) return "image/jpeg";
  if (signature === "89504e470d0a1a0a") return "image/png";
  if (signature.startsWith("52494646") && bytes.toString("latin1", 8, 12) === "WEBP") {
    const chunk = bytes.toString("latin1", 12, 16);
    // The animation flag lives in the first byte of a VP8X chunk.
    if (chunk === "VP8 " || chunk === "VP8L" ||
        (chunk === "VP8X" && bytes.length > 20 && !(bytes.readUInt8(20) & 2))) {
      return "image/webp";
    }
  }
  throw new ImageDownloadError("Please send a JPEG, PNG or non-animated WebP image.");
}

export async function downloadImage(
  token: string,
  file: { file_path?: string; file_size?: number },
  fetchImpl = globalThis.fetch,
): Promise<string> {
  if ((file.file_size ?? 0) > MAX_IMAGE_BYTES) throw new ImageDownloadError(tooLarge);
  const path = file.file_path;
  if (!path || !/^(?:[\w-]+\/)*[\w-]+(?:\.[\w-]+)*$/.test(path) || !/^[\w:-]+$/.test(token)) {
    throw new ImageDownloadError(unavailable);
  }

  try {
    const response = await fetchImpl(`https://api.telegram.org/file/bot${token}/${path}`, {
      redirect: "error",
      signal: AbortSignal.timeout(20_000),
    });
    const reader = response.body?.getReader();
    try {
      if (!response.ok || !reader) throw new ImageDownloadError(unavailable);
      if (Number(response.headers.get("content-length")) > MAX_IMAGE_BYTES) {
        throw new ImageDownloadError(tooLarge);
      }

      const chunks: Uint8Array[] = [];
      let size = 0;
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        size += value.byteLength;
        if (size > MAX_IMAGE_BYTES) throw new ImageDownloadError(tooLarge);
        chunks.push(value);
      }
      const bytes = Buffer.concat(chunks, size);
      return `data:${detectImageType(bytes)};base64,${bytes.toString("base64")}`;
    } finally {
      await reader?.cancel().catch(() => undefined);
    }
  } catch (error) {
    // Network errors may include the bot token from the download URL.
    if (error instanceof ImageDownloadError) throw error;
    throw new ImageDownloadError(unavailable);
  }
}
