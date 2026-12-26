import assert from "node:assert/strict";
import { test } from "node:test";
import { ConfigError, readConfig } from "../src/config.js";

const required = {
  TELEGRAM_BOT_TOKEN: "123:fake",
  OPENAI_API_KEY: "test-secret",
  OPENAI_MODEL: "test-model",
};

test("a missing token, API key or model prevents startup without exposing secrets", () => {
  for (const key of Object.keys(required)) {
    assert.throws(() => readConfig({ ...required, [key]: " " }), (error) =>
      error instanceof ConfigError && error.message.includes(key) && !error.message.includes("test-secret"));
  }
  assert.throws(() => readConfig({ ...required, TELEGRAM_BOT_TOKEN: "x" }), ConfigError);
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
  assert.deepEqual(readConfig(required).tools, ["code_interpreter", "image_generation"]);
  assert.deepEqual(readConfig({ ...required, OPENAI_TOOLS: "" }).tools, []);
  assert.deepEqual(readConfig({ ...required, OPENAI_TOOLS: " image_generation " }).tools, ["image_generation"]);
  assert.throws(() => readConfig({ ...required, OPENAI_TOOLS: "unsupported" }), ConfigError);
});
