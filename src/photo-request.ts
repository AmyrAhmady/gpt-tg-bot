import type { FunctionTool } from "openai/resources/responses/responses";
import type { History, Media } from "./history.js";
import type { Message } from "./messages.js";
import { PdfError } from "./pdf.js";

export const photoTool: FunctionTool = {
  type: "function",
  name: "combine_photos",
  description: "Make and send a simple PDF of recent photos in order, one per page. Use only if the user requests it. The bot has the originals.",
  strict: true,
  parameters: {
    type: "object",
    properties: {
      count: { type: "integer", description: "Number of most recent images requested, or 0 for the latest album or image." },
    },
    required: ["count"],
    additionalProperties: false,
  },
};

// Keep direct commands and simple photo requests local. Leave custom layouts,
// questions and other languages to the model, which can also invoke photoTool.
export function pdfRequest(text: string): number | undefined {
  if (/^\/pdf(?:@\w+)?(?:\s|$)/i.test(text)) {
    const command = /^\/pdf(?:@\w+)?(?:\s+([1-9]|10))?$/i.exec(text);
    if (!command) throw new PdfError("Use /pdf or /pdf followed by a number from 1 to 10.");
    return Number(command[1] ?? 0);
  }
  const normalized = text.toLowerCase().replace(/[.!?]+$/, "").replace(/\s+/g, " ")
    .replace(/^(?:let['’]?s |please |can you |could you )/, "");
  const match = /^(?:make|create|build|generate) (?:a |one )?pdf (?:of|from|with) (?:(?:these|the|my|last|the last) )?(?:(\d+) )?(?:images?|photos?|pictures?)$/.exec(normalized);
  if (match?.[1] && !Number(match[1])) throw new PdfError("Please choose 1 to 10 images for the PDF.");
  return match ? Number(match[1] ?? 0) : undefined;
}

const images = (media: Media[] = []) => media.filter((file) => file.kind === "image");

export function photoGroups(history: History, message: Message): Media[][] {
  const current = images(message.uploads);
  if (message.uploads?.length) return current.length ? [current] : [];
  const prior = history.turns.flatMap((turn) => [images(turn.uploads), images(turn.outputs)])
    .filter((group) => group.length);
  const target = message.replyTo?.media;
  if (target?.kind === "document") return [];
  if (target?.kind === "image") {
    const album = prior.findLast((group) => group.some((image) => image.fileId === target.fileId));
    return [album ?? [target]];
  }
  return prior;
}

export function selectPhotos(groups: Media[][], count: number): Media[] {
  if (!Number.isInteger(count) || count < 0 || count > 10) {
    throw new PdfError("I can put 1 to 10 images in a PDF. Try /pdf 10.");
  }
  const latest = groups.at(-1);
  if (!latest) throw new PdfError("Send photos first, or reply to a photo with /pdf.");
  // Don't fill an incomplete album with unrelated older photos.
  const available = latest.length > 1 ? latest : groups.flat();
  if (count > available.length) {
    throw new PdfError(`I found ${available.length} of the ${count} requested images. Please send them together as an album.`);
  }
  return count ? available.slice(-count) : latest;
}
