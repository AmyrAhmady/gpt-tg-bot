import assert from "node:assert/strict";
import { test } from "node:test";
import { PDFDocument, PDFRawStream } from "pdf-lib";
import sharp from "sharp";
import { imagesToPdf, PdfError } from "../src/pdf.js";

test("ten images produce ten ordered A4 pages with EXIF rotation and a white background", async () => {
  const ids = ["8", "2", "5", "1", "3", "7", "4", "6", "0", "9"];
  const loaded: string[] = [];
  const bytes = await imagesToPdf(ids, async (id) => {
    loaded.push(id);
    const width = 32 + Number(id);
    const background = id === "0" ? "transparent" : "red";
    const source = sharp({ create: { width, height: 16, channels: 4, background } });
    const format = id === "0" ? "png" : id === "9" ? "jpeg" : "webp";
    if (format === "jpeg") source.withMetadata({ orientation: 6 });
    const image = await source.toFormat(format).toBuffer();
    return `data:image/${format};base64,${image.toString("base64")}`;
  });
  assert.deepEqual(loaded, ids);
  const pdf = await PDFDocument.load(bytes);
  assert.equal(pdf.getPageCount(), 10);
  for (const [index, page] of pdf.getPages().entries()) {
    const id = ids[index];
    const embedded = page.node.normalizedEntries().XObject.values();
    assert.equal(embedded.length, 1);
    const stream = pdf.context.lookup(embedded[0]);
    assert.ok(stream instanceof PDFRawStream);
    const { data, info } = await sharp(stream.getContents()).raw().toBuffer({ resolveWithObject: true });
    const rotated = id === "9";
    assert.equal(page.getHeight() > page.getWidth(), rotated);
    assert.equal(rotated ? info.height : info.width, 32 + Number(id));
    if (id === "0") assert.deepEqual([...data.subarray(0, 3)], [255, 255, 255]);
  }
});

test("invalid PDF page counts fail before downloading", async () => {
  let downloads = 0;
  for (const ids of [[], Array<string>(11).fill("a")]) {
    await assert.rejects(imagesToPdf(ids, async () => { downloads++; return ""; }), PdfError);
  }
  assert.equal(downloads, 0);
});

test("missing and damaged images abort the PDF without leaking download details", async () => {
  const png = await sharp({ create: { width: 10, height: 10, channels: 3, background: "blue" } }).png().toBuffer();
  for (const broken of ["missing", "damaged"]) {
    const loaded: string[] = [];
    await assert.rejects(imagesToPdf(["first", broken, "next"], async (id) => {
      loaded.push(id);
      if (id === "missing") throw new Error("private-token");
      if (id === "damaged") return "data:image/jpeg;base64,/9j/4A==";
      return "data:image/png;base64," + png.toString("base64");
    }), (error) => error instanceof PdfError && error.message.includes("image 2") &&
      !error.message.includes("private-token"));
    assert.deepEqual(loaded, ["first", broken]);
  }
});
