import assert from "node:assert/strict";
import { test } from "node:test";
import { AlbumCollector } from "../src/albums.js";

test("only distinct items postpone an album and only its first update receives the sorted result", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const albums = new AlbumCollector<{ message_id: number; caption?: string }>(100);
  let flushed = false;
  const first = albums.collect("1:a", { message_id: 3 }).then((items) => {
    flushed = true;
    return items;
  });
  t.mock.timers.tick(80);
  assert.equal(await albums.collect("1:a", { message_id: 1, caption: "PDF" }), undefined);
  t.mock.timers.tick(50);
  assert.equal(await albums.collect("1:a", { message_id: 1 }), undefined);
  assert.equal(flushed, false);
  t.mock.timers.tick(50);
  assert.deepEqual(await first, [{ message_id: 1, caption: "PDF" }, { message_id: 3 }]);
});

test("a full album resolves immediately, independently of another chat and late duplicates", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const albums = new AlbumCollector();
  const other = albums.collect("2:a", { message_id: 1 });
  const messages = Array.from({ length: 10 }, (_, index) => ({ message_id: index + 1 }));
  const results = await Promise.all([...messages].reverse().map((item) => albums.collect("1:a", item)));
  assert.deepEqual(results, [messages, ...Array(9).fill(undefined)]);
  assert.equal(await albums.collect("1:a", { message_id: 10 }), undefined);
  t.mock.timers.tick(850);
  assert.deepEqual(await other, [{ message_id: 1 }]);
});
