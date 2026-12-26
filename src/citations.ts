import type { ResponseOutputText } from "openai/resources/responses/responses";
import { splitReply } from "./telegram-io.js";

function webAddress(value: string) {
  try {
    const url = new URL(value);
    if (["http:", "https:"].includes(url.protocol) && !url.username && !url.password) return url;
  } catch {
    // Don't turn malformed annotations into Telegram links.
  }
  return undefined;
}

// Normalize citation markers before cleaning attachment links or trimming text.
// Keep URLs in the stored answer so follow-up questions can refer to sources.
export function citedText(part: ResponseOutputText): string {
  const sources = (part.annotations ?? []).filter((item) => item.type === "url_citation")
    .sort((a, b) => a.start_index - b.start_index);
  if (!sources.length) return part.text;

  const chars = Array.from(part.text);
  let result = "";
  let cursor = 0;
  for (const source of sources) {
    const { start_index: start, end_index: end } = source;
    const url = webAddress(source.url);
    if (!url || start < cursor || end < start || end > chars.length) continue;
    const marker = chars.slice(start, end).join("");
    result += chars.slice(cursor, start).join("");
    // Some annotations mark prose instead of a link. Preserve the prose.
    if (!marker.includes(source.url) && !/^\(?\[[^\]]+\](?:\(.*\))?\)?$|^\uE200.*\uE201$/u.test(marker)) {
      result += marker;
    }
    const href = url.href.replaceAll("(", "%28").replaceAll(")", "%29");
    if (result && !/\s$/.test(result)) result += " ";
    result += `[${url.hostname}](${href})`;
    cursor = end;
  }
  return result + chars.slice(cursor).join("");
}

type TextLink = { type: "text_link"; url: string; offset: number; length: number };

// Use native entities so arbitrary chat text never has to be parsed as HTML or Markdown.
export function telegramReplies(answer: string) {
  const links: TextLink[] = [];
  let text = "";
  let cursor = 0;
  for (const match of answer.matchAll(/\[([\w.-]+)\]\((https?:\/\/[^\s()]+)\)/gi)) {
    const url = webAddress(match[2]!);
    if (!url || url.hostname !== match[1]) continue;
    text += answer.slice(cursor, match.index);
    const label = `[${url.hostname}]`;
    links.push({ type: "text_link", url: url.href, offset: text.length, length: label.length });
    text += label;
    cursor = match.index + match[0].length;
  }
  text += answer.slice(cursor);

  let start = 0;
  return splitReply(text).map((part) => {
    const end = start + part.length;
    const entities: TextLink[] = [];
    for (const link of links) {
      // Telegram offsets are UTF-16 units relative to this particular message.
      const left = Math.max(start, link.offset);
      const right = Math.min(end, link.offset + link.length);
      if (left < right) entities.push({ ...link, offset: left - start, length: right - left });
    }
    start = end;
    return { text: part, entities };
  });
}
