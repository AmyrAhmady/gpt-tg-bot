import { autoRetry } from "@grammyjs/auto-retry";
import { sequentialize } from "@grammyjs/runner";
import { Bot, GrammyError, InputFile, type Context } from "grammy";
import type { Message as TelegramMessage } from "grammy/types";
import { APIError } from "openai";
import { AlbumCollector } from "./albums.js";
import { telegramReplies } from "./citations.js";
import type { Conversation } from "./conversation.js";
import { parseMessages } from "./messages.js";
import { OutputError } from "./outputs.js";
import { PdfError } from "./pdf.js";
import { preparePhoto } from "./telegram-photo.js";
import {
  downloadDocument, downloadImage, ImageDownloadError, MAX_FILE_BYTES,
} from "./telegram-io.js";

type BotOptions = {
  token: string;
  allowedUserIds: ReadonlySet<number>;
  chat: Pick<Conversation, "reply" | "compact" | "clear" | "lastFiles">;
};

export const commands = [
  { command: "help", description: "How to chat and send files" },
  { command: "id", description: "Show your Telegram user ID" },
  { command: "pdf", description: "Combine the latest photos, for example /pdf 10" },
  { command: "resend", description: "Repeat the latest photo or file delivery" },
  { command: "compact", description: "Summarize earlier exchanges" },
  { command: "reset", description: "Forget your conversation" },
];

const help = [
  "Send or forward a message, reply to an old one, or attach a photo or document.",
  "I can read JPEG, PNG, static WebP, PDF, text, CSV, DOCX, XLSX and PPTX files.",
  "For a PDF, send up to 10 photos as one album with /pdf as the caption.",
  "Images arrive as photos. Ask for a file when you need the original quality or transparency.",
  "When web search is enabled, I can look up current information and link to my sources.",
  "I use OpenAI for chat and remember conversations across restarts. Long chats are summarized.",
  "",
  ...commands.slice(1).map(({ command, description }) => `/${command} — ${description}`),
].join("\n");

async function withTyping<T>(ctx: Context, task: () => Promise<T>): Promise<T> {
  const typing = () => ctx.replyWithChatAction("typing").catch(() => undefined);
  void typing();
  const timer = setInterval(typing, 4500);
  try {
    return await task();
  } finally {
    clearInterval(timer);
  }
}

// Raw SDK errors can include requests, user text, or token-bearing URLs.
export function diagnostic(error: unknown): string {
  if (error instanceof GrammyError) return `Telegram API error ${error.error_code}.`;
  if (error instanceof APIError) return `OpenAI API error (${error.status ?? "connection failed"}).`;
  return "Could not complete the request. Check the connection and local history directory.";
}

export function createBot({ token, allowedUserIds, chat }: BotOptions): Bot {
  const bot = new Bot(token);
  const albums = new AlbumCollector<TelegramMessage>();
  const ordered = sequentialize<Context>((ctx) => String(ctx.from!.id));
  bot.api.config.use(autoRetry({ maxRetryAttempts: 2, maxDelaySeconds: 30, rethrowHttpErrors: true }));

  async function respond(ctx: Context, items: TelegramMessage[]) {
    const message = parseMessages(items);
    const answer = await withTyping(ctx, () => chat.reply(ctx.from!.id, message, {
      async load(media) {
        const file = await ctx.api.getFile(media.fileId);
        return media.kind === "image"
          ? downloadImage(token, file, globalThis.fetch, media.name ? MAX_FILE_BYTES : undefined)
          : downloadDocument(token, file, media.name ?? "");
      },
      async send({ bytes, name, kind, delivery }) {
        if (kind === "image" && delivery !== "document") {
          const photo = await preparePhoto(bytes);
          const sent = await ctx.replyWithPhoto(new InputFile(photo.bytes, photo.name));
          const largest = sent.photo.reduce((best, size) =>
            size.width * size.height > best.width * best.height ? size : best);
          return largest.file_id;
        }
        const sent = await ctx.replyWithDocument(new InputFile(bytes, name));
        return sent.document.file_id;
      },
    }));
    for (const { text, entities } of telegramReplies(answer)) {
      if (text.trim()) await ctx.reply(text, { entities, link_preview_options: { is_disabled: true } });
    }
  }

  bot.on("message", async (ctx) => {
    if (ctx.chat.type !== "private" || ctx.from.is_bot) return;
    const incoming = ctx.message;
    const direct = !incoming.forward_origin;
    if (direct && ctx.hasCommand("id")) {
      await ctx.reply(`Your Telegram user ID is ${ctx.from.id}.`);
      return;
    }
    if (!allowedUserIds.has(ctx.from.id)) {
      await ctx.reply(`This bot is private. Ask the owner to allow your Telegram ID ${ctx.from.id}.`);
      return;
    }

    // Register the album before taking the user's queue slot. Subsequent photos
    // can join while the first update waits, and the next question stays behind it.
    const batch = incoming.media_group_id
      ? albums.collect(`${ctx.chat.id}:${incoming.media_group_id}`, incoming)
      : undefined;
    await ordered(ctx, async () => {
      if (batch) {
        const items = await batch;
        if (items) await respond(ctx, items);
        return;
      }
      if (direct && ctx.hasCommand(["start", "help"])) {
        await ctx.reply(help);
      } else if (direct && ctx.hasCommand("reset")) {
        await chat.clear(ctx.from.id);
        await ctx.reply("I cleared my memory of this chat. Your Telegram messages are still here.");
      } else if (direct && ctx.hasCommand("compact")) {
        const changed = await withTyping(ctx, () => chat.compact(ctx.from.id));
        await ctx.reply(changed ? "I summarized the earlier conversation." : "There’s too little history to summarize yet.");
      } else if (direct && ctx.hasCommand("resend")) {
        const files = await chat.lastFiles(ctx.from.id);
        if (!files.length) await ctx.reply("I have no generated files saved for this chat.");
        for (const file of files) {
          // Telegram file IDs are type-specific. All pre-upgrade outputs were documents.
          if (file.delivery === "photo") await ctx.replyWithPhoto(file.fileId);
          else await ctx.replyWithDocument(file.fileId);
        }
      } else if (direct && incoming.entities?.[0]?.type === "bot_command" &&
          incoming.entities[0].offset === 0 && !ctx.hasCommand("pdf")) {
        await ctx.reply("Unknown command. Try /help.");
      } else {
        await respond(ctx, [incoming]);
      }
    });
  });

  bot.catch(async ({ ctx, error }) => {
    const show = error instanceof ImageDownloadError || error instanceof PdfError || error instanceof OutputError;
    if (!show) console.error(diagnostic(error));
    const message = show ? error.message : "I couldn’t finish that request. Please try again.";
    await ctx.reply(message).catch(() => undefined);
  });
  return bot;
}
