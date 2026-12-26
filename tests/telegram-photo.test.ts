import assert from "node:assert/strict";
import { test } from "node:test";
import sharp from "sharp";
import { OutputError } from "../src/outputs.js";
import { preparePhoto } from "../src/telegram-photo.js";

function sample(width: number, height: number) {
  return sharp({ create: { width, height, channels: 3, background: "black" } });
}

test("normal JPEG and PNG photos retain the original bytes", async () => {
  for (const format of ["jpeg", "png"] as const) {
    const original = await sample(100, 100).toFormat(format).toBuffer();
    const photo = await preparePhoto(original);
    assert.equal(photo.bytes, original);
    assert.equal(photo.name, format === "jpeg" ? "photo.jpg" : "photo.png");
  }
});

test("WebP photos become JPEG with EXIF orientation applied", async () => {
  const original = await sample(40, 100).withMetadata({ orientation: 6 }).webp().toBuffer();
  const { bytes } = await preparePhoto(original);
  const { format, width, height } = await sharp(bytes).metadata();
  assert.deepEqual([format, width, height], ["jpeg", 100, 40]);
});

test("panoramas get white padding on the shorter axis without cropping the image", async () => {
  for (const [width, height] of [[1000, 10], [10, 1000]] as const) {
    const { bytes } = await preparePhoto(await sample(width, height).png().toBuffer());
    const { data, info } = await sharp(bytes).greyscale().raw().toBuffer({ resolveWithObject: true });
    assert.equal(Math.max(info.width, info.height), 1000);
    assert.equal(Math.min(info.width, info.height), 50);
    assert.ok(data[0]! > 240);
    assert.ok(data[25 * info.width + 25]! < 10);
  }
});

test("photos exceeding the dimension or upload limits are reduced in memory", async () => {
  const large = await sample(9600, 480).jpeg().toBuffer();
  const oversized = Buffer.concat([await sample(100, 100).jpeg().toBuffer()], 10_000_001);
  for (const input of [large, oversized]) {
    const { bytes } = await preparePhoto(input);
    const { width, height } = await sharp(bytes).metadata();
    assert.ok(width + height <= 10_000 && width <= 20 * height);
    assert.ok(bytes.length <= 10_000_000);
  }
});

test("corrupt bytes produce a safe photo preparation error", async () => {
  await assert.rejects(preparePhoto(Buffer.from("sensitive input")), (error) =>
    error instanceof OutputError && !error.message.includes("sensitive"));
});
