import { autoRetry } from "@grammyjs/auto-retry";
import { sequentialize } from "@grammyjs/runner";
import { Bot, GrammyError, type Context } from "grammy";
import type { Message as TelegramMessage } from "grammy/types";
import { APIError } from "openai";
import type { Conversation, Message } from "./conversation.js";
import { downloadImage, ImageDownloadError, MAX_IMAGE_BYTES, splitReply } from "./telegram-io.js";

type BotOptions = {
  token: string;
  allowedUserIds: ReadonlySet<number>;
  chat: Pick<Conversation, "reply" | "compact" | "clear">;
};

export const commands = [
  { command: "help", description: "How to chat and send images" },
  { command: "id", description: "Show your Telegram user ID" },
  { command: "compact", description: "Summarize earlier exchanges" },
  { command: "reset", description: "Forget your conversation" },
];

const help = [
  "Send a message or attach a photo. Add a caption to ask a specific question.",
  "I can read JPEG, PNG and static WebP images up to 8 MiB.",
  "Your messages and images go to OpenAI. I remember this chat across restarts.",
  "Long chats are summarized automatically.",
  "",
  ...commands.slice(1).map(({ command, description }) => `/${command} — ${description}`),
].join("\n");

function parseMessage(message: TelegramMessage): Message | undefined {
  const text = message.text?.trim();
  if (text) return { text };

  const photo = message.photo
    ?.filter((p) => (p.file_size ?? 0) <= MAX_IMAGE_BYTES)
    .sort((a, b) => b.width * b.height - a.width * a.height)[0];
  const file = photo ?? message.document;
  if ((message.photo && !photo) || (file?.file_size ?? 0) > MAX_IMAGE_BYTES) {
    throw new ImageDownloadError("Please send a smaller image (8 MiB maximum).");
  }
  if (!file || (message.document && !/^image\/(jpeg|png|webp)$/i.test(message.document.mime_type ?? ""))) {
    return undefined;
  }
  return {
    text: message.caption?.trim() || "Please describe this image.",
    imageFileId: file.file_id,
  };
}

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
  bot.api.config.use(autoRetry({ maxRetryAttempts: 2, maxDelaySeconds: 30, rethrowHttpErrors: true }));

  const messages = bot.on("message");
  messages.use(async (ctx, next) => {
    if (ctx.chat.type === "private" && !ctx.from.is_bot) await next();
  });
  messages.command("id", async (ctx) => {
    await ctx.reply(`Your Telegram user ID is ${ctx.from.id}.`);
  });
  messages.use(async (ctx, next) => {
    if (!allowedUserIds.has(ctx.from.id)) {
      await ctx.reply(`This bot is private. Ask the owner to allow your Telegram ID ${ctx.from.id}.`);
      return;
    }
    await next();
  });
  messages.use(sequentialize((ctx) => String(ctx.from.id)));

  messages.command(["start", "help"], async (ctx) => {
    await ctx.reply(help);
  });
  messages.command("reset", async (ctx) => {
    await chat.clear(ctx.from.id);
    await ctx.reply("I cleared my memory of this chat. Your Telegram messages are still here.");
  });
  messages.command("compact", async (ctx) => {
    const changed = await withTyping(ctx, () => chat.compact(ctx.from.id));
    await ctx.reply(changed ? "I summarized the earlier conversation." : "There’s too little history to summarize yet.");
  });
  messages.use(async (ctx) => {
    const first = ctx.message.entities?.[0];
    if (first?.type === "bot_command" && first.offset === 0) {
      await ctx.reply("Unknown command. Try /help.");
      return;
    }
    const message = parseMessage(ctx.message);
    if (!message) {
      await ctx.reply("Send text, a photo, or a JPEG, PNG or static WebP file.");
      return;
    }

    const answer = await withTyping(ctx, () => chat.reply(ctx.from.id, message, async (id) => {
      const file = await ctx.api.getFile(id);
      return downloadImage(token, file);
    }));
    for (const part of splitReply(answer)) {
      if (part.trim()) await ctx.reply(part, { link_preview_options: { is_disabled: true } });
    }
  });

  bot.catch(async ({ ctx, error }) => {
    if (!(error instanceof ImageDownloadError)) console.error(diagnostic(error));
    const message = error instanceof ImageDownloadError
      ? error.message
      : "I couldn’t finish that request. Please try again.";
    await ctx.reply(message).catch(() => undefined);
  });
  return bot;
}
