import type { Message as TelegramMessage } from "grammy/types";
import type { Media } from "./history.js";
import {
  documentType, ImageDownloadError, MAX_FILE_BYTES, MAX_IMAGE_BYTES,
} from "./telegram-io.js";

export type Message = {
  text: string;
  uploads?: Media[];
  forwarded?: true;
  replyTo?: { text: string; media?: Media };
};

function attachment(message: TelegramMessage): Media | undefined {
  if (message.photo) {
    const photo = message.photo
      .filter((p) => (p.file_size ?? 0) <= MAX_IMAGE_BYTES)
      .sort((a, b) => b.width * b.height - a.width * a.height)[0];
    if (!photo) throw new ImageDownloadError("Please send a smaller photo (8 MiB maximum).");
    return { kind: "image", fileId: photo.file_id };
  }
  const doc = message.document;
  if (!doc) return;
  if ((doc.file_size ?? 0) > MAX_FILE_BYTES) {
    throw new ImageDownloadError("Please send a smaller file (19 MiB maximum).");
  }
  const name = doc.file_name?.split(/[\\/]/).at(-1)?.replace(/[\x00-\x1f]/g, "_").slice(-120)
    || (doc.mime_type === "application/pdf" ? "document.pdf" : "attachment");
  if (/^image\/(jpeg|png|webp)$/i.test(doc.mime_type ?? "") || /\.(jpe?g|png|webp)$/i.test(name)) {
    return { kind: "image", fileId: doc.file_id, name };
  }
  if (!documentType(name)) throw new ImageDownloadError("Please send an image, PDF, text, spreadsheet or Office file.");
  return { kind: "document", fileId: doc.file_id, name };
}

export function parseMessages(items: TelegramMessage[]): Message {
  const uploads = items.flatMap((item) => {
    const file = attachment(item);
    if (!file && !item.text) throw new ImageDownloadError("Send text, a photo or a supported document. See /help.");
    return file ? [file] : [];
  });
  const text = items.map((item) => (item.text ?? item.caption)?.trim()).filter(Boolean).join("\n");
  const message: Message = { text };
  if (uploads.length) message.uploads = uploads;
  if (items.some((item) => item.forward_origin)) message.forwarded = true;

  // Telegram supplies the original message even when it has fallen out of local history.
  const source = items.find((item) => item.reply_to_message || item.quote);
  if (source) {
    const original = source.reply_to_message;
    const sameChat = original?.chat.id === source.chat.id ? original : undefined;
    const media = sameChat && attachment(sameChat);
    const context = sameChat?.text ?? sameChat?.caption ?? "";
    const quote = source.quote?.text;
    const body = quote && quote !== context ? `${context}\nSelected quote: ${quote}`.trim() : context;
    if (media || body) message.replyTo = { text: body, ...(media && { media }) };
  }
  return message;
}
