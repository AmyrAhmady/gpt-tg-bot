import { randomUUID } from "node:crypto";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";

export type Media = {
  kind: "image" | "document";
  fileId: string;
  name?: string;
  delivery?: "photo" | "document";
};
export type Turn = { user: string; assistant: string; uploads?: Media[]; outputs?: Media[] };
export type History = { summary: string; turns: Turn[] };

export interface HistoryStore {
  load(userId: number): Promise<History>;
  save(userId: number, history: History): Promise<void>;
  clear(userId: number): Promise<void>;
}

function invalidHistory(): Error {
  return new Error("Invalid conversation history.");
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

// Keep Telegram references only. Transient buffers and download URLs stay in memory.
function normalizeMedia(value: unknown): Media[] {
  if (!Array.isArray(value)) throw invalidHistory();
  return value.map((item: unknown): Media => {
    if (
      !isRecord(item) || (item.kind !== "image" && item.kind !== "document") ||
      typeof item.fileId !== "string" || !item.fileId.trim() || /^\s*data:/i.test(item.fileId)
    ) {
      throw invalidHistory();
    }
    const media: Media = { kind: item.kind, fileId: item.fileId };
    if ("name" in item) {
      if (typeof item.name !== "string") throw invalidHistory();
      media.name = item.name;
    }
    if ("delivery" in item) {
      if (item.delivery !== "photo" && item.delivery !== "document") throw invalidHistory();
      if (item.delivery === "photo" && item.kind !== "image") throw invalidHistory();
      media.delivery = item.delivery;
    }
    return media;
  });
}

function normalizeHistory(value: unknown): History {
  if (!isRecord(value) || typeof value.summary !== "string" || !Array.isArray(value.turns)) {
    throw invalidHistory();
  }
  const turns = value.turns.map((turn: unknown): Turn => {
    if (!isRecord(turn) || typeof turn.user !== "string" || typeof turn.assistant !== "string") {
      throw invalidHistory();
    }
    const result: Turn = { user: turn.user, assistant: turn.assistant };
    if ("uploads" in turn) result.uploads = normalizeMedia(turn.uploads);
    if ("outputs" in turn) result.outputs = normalizeMedia(turn.outputs);
    if ("imageFileId" in turn) {
      // Older records held one user photo. Upgrade them on the next save.
      if ("uploads" in turn) throw invalidHistory();
      result.uploads = normalizeMedia([{ kind: "image", fileId: turn.imageFileId }]);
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
