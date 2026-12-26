import assert from "node:assert/strict";
import { test } from "node:test";
import { ConfigError, readConfig } from "../src/config.js";

const required = {
  TELEGRAM_BOT_TOKEN: "123:fake",
  OPENAI_API_KEY: "test-secret",
};

test("a missing token or API key prevents startup without exposing secrets", () => {
  for (const key of Object.keys(required)) {
    assert.throws(() => readConfig({ ...required, [key]: " " }), (error) =>
      error instanceof ConfigError && error.message.includes(key) && !error.message.includes("test-secret"));
  }
  assert.throws(() => readConfig({ ...required, TELEGRAM_BOT_TOKEN: "x" }), ConfigError);
});

test("absent or blank model settings use Terra for chat and Luna for compaction", () => {
  for (const env of [required, { ...required, OPENAI_MODEL: " ", OPENAI_COMPACTION_MODEL: "" }]) {
    const config = readConfig(env);
    assert.equal(config.model, "gpt-6.1-terra");
    assert.equal(config.compactionModel, "gpt-6-luna");
  }
});

test("chat and compaction models can be overridden independently", () => {
  const chat = readConfig({ ...required, OPENAI_MODEL: " custom-chat " });
  assert.equal(chat.model, "custom-chat");
  assert.equal(chat.compactionModel, "gpt-6-luna");
  const summary = readConfig({ ...required, OPENAI_COMPACTION_MODEL: " custom-summary " });
  assert.equal(summary.model, "gpt-6.1-terra");
  assert.equal(summary.compactionModel, "custom-summary");
});

test("AI access defaults to nobody and requires explicit numeric IDs", () => {
  assert.equal(readConfig(required).allowedUserIds.size, 0);
  const config = readConfig({ ...required, ALLOWED_USER_IDS: "1, 4294967297,1" });
  assert.deepEqual([...config.allowedUserIds], [1, 4294967297]);
  for (const ids of ["*", "0", "1,", "-123", "4.5", "1e2", "999999999999999999"]) {
    assert.throws(() => readConfig({ ...required, ALLOWED_USER_IDS: ids }), ConfigError);
  }
});

test("the owner can limit hosted tools or turn them off", () => {
  assert.deepEqual(readConfig(required).tools, ["code_interpreter", "image_generation", "web_search"]);
  assert.deepEqual(readConfig({ ...required, OPENAI_TOOLS: "" }).tools, []);
  assert.deepEqual(readConfig({ ...required, OPENAI_TOOLS: " web_search,web_search " }).tools, ["web_search"]);
  assert.deepEqual(readConfig({ ...required, OPENAI_TOOLS: " image_generation " }).tools, ["image_generation"]);
  assert.throws(() => readConfig({ ...required, OPENAI_TOOLS: "unsupported" }), ConfigError);
});
