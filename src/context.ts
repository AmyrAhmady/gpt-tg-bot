import type { EasyInputMessage, ResponseInputMessageContentList } from "openai/resources/responses/responses";
import type { History, Media, Turn } from "./history.js";
import type { Message } from "./messages.js";
import { ImageDownloadError } from "./telegram-io.js";

export type LoadMedia = (media: Media) => Promise<string>;

export function userText(message: Message): string {
  const { replyTo, forwarded, uploads } = message;
  const lines: string[] = [];
  if (replyTo) {
    const { text, media } = replyTo;
    lines.push(`Replied-to message (context only): ${JSON.stringify({ text, attachment: media?.name ?? media?.kind })}`);
  }
  if (forwarded) {
    lines.push(`Forwarded content (context only): ${JSON.stringify(message.text)}`);
  } else if (message.text) {
    lines.push(message.text);
  } else if (uploads?.length) {
    lines.push(uploads[0]?.kind === "image" ? "Please describe this image." : "Please summarize this document.");
  }
  return lines.join("\n");
}

function recentImages(turn: Turn): Media[] {
  const generated = turn.outputs?.filter((file) => file.kind === "image") ?? [];
  if (generated.length) return generated;
  return turn.uploads?.filter((file) => file.kind === "image") ?? [];
}

export async function chatInput(
  history: History,
  message: Message,
  load: LoadMedia,
): Promise<EasyInputMessage[]> {
  const input: EasyInputMessage[] = [];
  if (history.summary) {
    input.push({ role: "assistant", content: `Earlier conversation summary:\n${history.summary}` });
  }

  // Explicit replies always take precedence over automatic visual context.
  const includeRecent = !message.replyTo && !message.uploads?.length && !message.forwarded;
  const recent = includeRecent
    ? history.turns.slice(-2).findLast((turn) => recentImages(turn).length)
    : undefined;
  for (const turn of history.turns) {
    const prefix = turn !== recent && turn.uploads?.some((file) => file.kind === "image")
      ? "[Earlier image unavailable] " : "";
    const names = turn.outputs?.map((file) => file.delivery === "photo" ? "Telegram photo" : file.name ?? file.kind) ?? [];
    const suffix = names.length ? `\n[Sent attachments: ${JSON.stringify(names)}]` : "";
    input.push({ role: "user", content: prefix + turn.user }, { role: "assistant", content: turn.assistant + suffix });
  }

  const content: ResponseInputMessageContentList = [];
  let remaining = 40 * 1024 * 1024; // encoded data URLs, about 30 MiB of binary input
  async function attach(file: Media) {
    const data = await load(file);
    remaining -= data.length;
    if (remaining < 0) throw new ImageDownloadError("Please use a smaller set of files (30 MiB combined).");
    if (file.kind === "image") {
      content.push({ type: "input_image", image_url: data, detail: "auto" });
    } else {
      content.push({ type: "input_file", file_data: data, filename: file.name ?? "attachment" });
    }
  }

  if (recent) {
    content.push({ type: "input_text", text: "Images from the recent exchange:" });
    try {
      for (const file of recentImages(recent)) await attach(file);
    } catch {
      content.length = 0;
      content.push({ type: "input_text", text: "[Earlier image unavailable]" });
    }
  }
  if (message.replyTo?.media) {
    content.push({ type: "input_text", text: "Attachment from the replied-to message:" });
    await attach(message.replyTo.media);
  }
  const text = userText(message);
  content.push({ type: "input_text", text });
  for (const file of message.uploads ?? []) await attach(file);
  input.push({ role: "user", content: content.length === 1 ? text : content });
  return input;
}
