import { existsSync } from "node:fs";
import { loadEnvFile } from "node:process";

export class ConfigError extends Error {}

export function readConfig(env: NodeJS.ProcessEnv) {
  function required(name: string) {
    const value = env[name]?.trim();
    if (!value) throw new ConfigError(`Set ${name} in .env or the environment.`);
    return value;
  }

  const token = required("TELEGRAM_BOT_TOKEN");
  if (!/^\d+:[\w-]+$/.test(token)) {
    throw new ConfigError("Check TELEGRAM_BOT_TOKEN in .env.");
  }

  const rawIds = env.ALLOWED_USER_IDS?.trim();
  const allowedUserIds = new Set<number>();
  for (const id of rawIds ? rawIds.split(",") : []) {
    if (!/^[1-9]\d*$/.test(id.trim()) || !Number.isSafeInteger(Number(id))) {
      throw new ConfigError("ALLOWED_USER_IDS must contain comma-separated positive Telegram user IDs.");
    }
    allowedUserIds.add(Number(id));
  }

  return {
    token,
    allowedUserIds,
    apiKey: required("OPENAI_API_KEY"),
    model: required("OPENAI_MODEL"),
  };
}

export function loadConfig() {
  if (existsSync(".env")) loadEnvFile(".env");
  return readConfig(process.env);
}
