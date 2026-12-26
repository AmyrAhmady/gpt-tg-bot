import { PDFDocument, PageSizes } from "pdf-lib";
import sharp from "sharp";
import { MAX_FILE_BYTES } from "./telegram-io.js";

// Never keep decoded user images in libvips' operation cache between requests.
sharp.cache(false);

const TOO_LARGE = "The PDF would exceed 19 MiB. Please try fewer or smaller images.";
const MARGIN = 18; // PDF points, one quarter inch

export class PdfError extends Error {}

async function preparePage(dataUrl: string) {
  const source = Buffer.from(dataUrl.slice(dataUrl.indexOf(",") + 1), "base64");
  return sharp(source, { limitInputPixels: 32_000_000 })
    .autoOrient()
    .resize(2800, 2800, { fit: "inside", withoutEnlargement: true })
    .flatten({ background: "white" })
    .jpeg({ quality: 90, chromaSubsampling: "4:4:4" })
    .toBuffer();
}

export async function imagesToPdf<T>(
  images: readonly T[],
  loadImage: (image: T) => Promise<string>,
): Promise<Buffer> {
  if (!images.length || images.length > 10) throw new PdfError("Please choose 1 to 10 images for the PDF.");

  const pdf = await PDFDocument.create();
  const [short, long] = PageSizes.A4;
  let total = 0;
  // Process one original at a time. Only the compressed pages need to stay in memory.
  for (const [index, source] of images.entries()) {
    try {
      const jpeg = await preparePage(await loadImage(source));
      total += jpeg.length;
      if (total > MAX_FILE_BYTES) throw new PdfError(TOO_LARGE);
      const image = await pdf.embedJpg(jpeg);
      const page = pdf.addPage(image.width > image.height ? [long, short] : [short, long]);
      const { width, height } = page.getSize();
      const fit = image.scaleToFit(width - 2 * MARGIN, height - 2 * MARGIN);
      page.drawImage(image, {
        ...fit,
        x: (width - fit.width) / 2,
        y: (height - fit.height) / 2,
      });
    } catch (error) {
      if (error instanceof PdfError) throw error;
      throw new PdfError(`I couldn’t read image ${index + 1}. Please resend it as a smaller JPEG, PNG or WebP.`);
    }
  }
  const bytes = await pdf.save();
  if (bytes.length > MAX_FILE_BYTES) throw new PdfError(TOO_LARGE);
  return Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
}
