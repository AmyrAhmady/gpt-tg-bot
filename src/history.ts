import { randomUUID } from "node:crypto";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";

export type Turn = { user: string; assistant: string; imageFileId?: string };
export type History = { summary: string; turns: Turn[] };

export interface HistoryStore {
  load(userId: number): Promise<History>;
  save(userId: number, history: History): Promise<void>;
  clear(userId: number): Promise<void>;
}

function invalidHistory(): Error {
  return new Error("Invalid conversation history.");
}

// Project onto the persisted fields so transient image buffers cannot be serialized.
function normalizeHistory(value: unknown): History {
  if (
    !value || typeof value !== "object" ||
    !("summary" in value) || typeof value.summary !== "string" ||
    !("turns" in value) || !Array.isArray(value.turns)
  ) {
    throw invalidHistory();
  }
  const turns = value.turns.map((turn: unknown): Turn => {
    if (
      !turn || typeof turn !== "object" ||
      !("user" in turn) || typeof turn.user !== "string" ||
      !("assistant" in turn) || typeof turn.assistant !== "string"
    ) {
      throw invalidHistory();
    }
    const result: Turn = { user: turn.user, assistant: turn.assistant };
    if ("imageFileId" in turn) {
      if (typeof turn.imageFileId !== "string" || !turn.imageFileId.trim()) {
        throw invalidHistory();
      }
      result.imageFileId = turn.imageFileId;
    }
    return result;
  });
  return { summary: value.summary, turns };
}

/** Callers serialize read-modify-write operations for each user. */
export class FileHistoryStore implements HistoryStore {
  constructor(private readonly directory: string) {}

  private pathFor(userId: number): string {
    if (!Number.isSafeInteger(userId) || userId <= 0) {
      throw new Error("Invalid Telegram user ID.");
    }
    return join(this.directory, `${userId}.json`);
  }

  async load(userId: number): Promise<History> {
    const path = this.pathFor(userId);
    let raw: string;
    try {
      raw = await readFile(path, "utf8");
    } catch (error) {
      if (error instanceof Error && "code" in error && error.code === "ENOENT") {
        return { summary: "", turns: [] };
      }
      throw error;
    }

    try {
      return normalizeHistory(JSON.parse(raw));
    } catch {
      // JSON syntax errors can include the user's private message text.
      throw invalidHistory();
    }
  }

  async save(userId: number, history: History): Promise<void> {
    const path = this.pathFor(userId);
    const data = JSON.stringify(normalizeHistory(history));
    await mkdir(this.directory, { recursive: true, mode: 0o700 });
    const temporary = `${path}.${randomUUID()}.tmp`;
    try {
      await writeFile(temporary, data, { flag: "wx", mode: 0o600, flush: true });
      await rename(temporary, path);
    } catch (error) {
      await rm(temporary, { force: true });
      throw error;
    }
  }

  async clear(userId: number): Promise<void> {
    await rm(this.pathFor(userId), { force: true });
  }
}
