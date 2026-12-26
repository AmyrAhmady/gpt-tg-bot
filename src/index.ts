import { run } from "@grammyjs/runner";
import OpenAI from "openai";
import { commands, createBot, diagnostic } from "./bot.js";
import { ConfigError, loadConfig } from "./config.js";
import { Conversation } from "./conversation.js";
import { FileHistoryStore } from "./history.js";

async function main() {
  const { token, allowedUserIds, apiKey, model, tools, compactionModel } = loadConfig();
  const client = new OpenAI({ apiKey, timeout: 180_000, maxRetries: 1, logLevel: "off" });
  const chat = new Conversation(new FileHistoryStore("data/history"), client, model, tools, compactionModel);
  const bot = createBot({ token, allowedUserIds, chat });

  await bot.init();
  await bot.api.setMyCommands(commands);
  if (!allowedUserIds.size) {
    console.warn("AI access is disabled. Send /id to the bot, set ALLOWED_USER_IDS, and restart.");
  }
  const runner = run(bot, {
    runner: { fetch: { allowed_updates: ["message"] }, silent: true },
    sink: { concurrency: 16 },
  });
  console.log(`Listening for private messages at @${bot.botInfo.username}.`);
  const stop = () => { void runner.stop(); };
  process.once("SIGINT", stop);
  process.once("SIGTERM", stop);
  await runner.task();
}

main().catch((error: unknown) => {
  console.error(error instanceof ConfigError ? error.message : diagnostic(error));
  process.exitCode = 1;
});
