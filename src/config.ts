import { existsSync } from "node:fs";
import { loadEnvFile } from "node:process";

export class ConfigError extends Error {}

export const DEFAULT_MODEL = "gpt-6.1-terra";
export const DEFAULT_COMPACTION_MODEL = "gpt-6-luna";
export const DEFAULT_TOOLS = ["code_interpreter", "image_generation", "web_search"] as const;
export type HostedTool = typeof DEFAULT_TOOLS[number];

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

  const toolNames = env.OPENAI_TOOLS ?? DEFAULT_TOOLS.join(",");
  const tools = new Set<HostedTool>();
  for (const name of toolNames.split(",").map((tool) => tool.trim()).filter(Boolean)) {
    const tool = DEFAULT_TOOLS.find((option) => option === name);
    if (!tool) throw new ConfigError(`OPENAI_TOOLS accepts ${DEFAULT_TOOLS.join(", ")}.`);
    tools.add(tool);
  }

  return {
    token,
    allowedUserIds,
    apiKey: required("OPENAI_API_KEY"),
    model: env.OPENAI_MODEL?.trim() || DEFAULT_MODEL,
    compactionModel: env.OPENAI_COMPACTION_MODEL?.trim() || DEFAULT_COMPACTION_MODEL,
    tools: [...tools],
  };
}

export function loadConfig() {
  if (existsSync(".env")) loadEnvFile(".env");
  return readConfig(process.env);
}
