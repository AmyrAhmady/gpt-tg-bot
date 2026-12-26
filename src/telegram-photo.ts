import sharp from "sharp";
import { OutputError } from "./outputs.js";

const MAX_BYTES = 10_000_000;
const MAX_RATIO = 20;

/** Prepare a sendPhoto upload. Never modify the source used for document delivery. */
export async function preparePhoto(bytes: Buffer): Promise<{ bytes: Buffer; name: string }> {
  try {
    const source = sharp(bytes, { limitInputPixels: 32_000_000 });
    const { format, autoOrient: { width, height }, orientation } = await source.metadata();
    if ((format === "jpeg" || format === "png") && (!orientation || orientation === 1) &&
        bytes.length <= MAX_BYTES && width + height <= 10_000 &&
        Math.max(width, height) <= MAX_RATIO * Math.min(width, height)) {
      return { bytes, name: format === "png" ? "photo.png" : "photo.jpg" };
    }

    // Fit within Telegram's combined dimension limit. Pad panoramas without cropping.
    // A highly detailed first pass may still exceed the byte limit.
    for (const edge of [4096, 2048]) {
      const scale = Math.min(1, edge / Math.max(width, height));
      const w = Math.round(width * scale);
      const h = Math.round(height * scale);
      const photo = await source.clone().autoOrient()
        .resize(Math.max(w, Math.ceil(h / MAX_RATIO)), Math.max(h, Math.ceil(w / MAX_RATIO)),
          { fit: "contain", background: "white" })
        .flatten({ background: "white" })
        .jpeg({ quality: 90 })
        .toBuffer();
      if (photo.length <= MAX_BYTES) return { bytes: photo, name: "photo.jpg" };
    }
  } catch {
    // Decoder errors can contain private details. Only surface the safe message below.
  }
  throw new OutputError("I couldn’t prepare this image as a Telegram photo. Try requesting it as a file.");
}
