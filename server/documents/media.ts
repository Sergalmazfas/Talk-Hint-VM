import sharp from "sharp";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { mkdtemp, writeFile, readFile, readdir, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ChatError } from "../chat/contracts";

const run = promisify(execFile);
export const MAX_DOC_BYTES = 2 * 1024 * 1024;
export const MAX_DOC_PAGES = 10;
export const MAX_CHUNKED_PDF_BYTES = 10 * 1024 * 1024;
export const MAX_CHUNKED_PDF_PAGES = 50;
export const MAX_IMAGE_PIXELS = 16_000_000;
export type PreparedDocument = { images: string[]; pageCount: number; warnings: string[] };
export function sortedPageNames(names: string[]) {
  return names.filter(n => /^page-\d+\.png$/.test(n))
    .sort((a, b) => Number(a.match(/\d+/)![0]) - Number(b.match(/\d+/)![0]));
}
export function verifyDocumentBytes(bytes: Buffer, mime: string) {
  if (!bytes.length || bytes.length > MAX_DOC_BYTES) throw new ChatError("DOCUMENT_SIZE_LIMIT", 413);
  const valid = mime === "application/pdf" ? bytes.subarray(0, 5).toString() === "%PDF-"
    : mime === "image/png" ? bytes.subarray(0, 8).equals(Buffer.from("89504e470d0a1a0a", "hex"))
    : mime === "image/jpeg" && bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255;
  if (!valid) throw new ChatError("DOCUMENT_MIME_INVALID", 415);
}
async function photo(bytes: Buffer) {
  try {
    // Re-encoding strips EXIF/GPS, has no original-bytes fallback.
    return await sharp(bytes, { limitInputPixels: MAX_IMAGE_PIXELS, animated: false })
      .rotate().resize({ width: 1800, height: 1800, fit: "inside", withoutEnlargement: true })
      .grayscale().normalize().sharpen().jpeg({ quality: 90 }).timeout({ seconds: 8 }).toBuffer();
  } catch { throw new ChatError("DOCUMENT_IMAGE_INVALID", 422); }
}
export async function prepareDocument(bytes: Buffer, mime: string): Promise<PreparedDocument> {
  verifyDocumentBytes(bytes, mime);
  if (mime !== "application/pdf") return {
    images: [`data:image/jpeg;base64,${(await photo(bytes)).toString("base64")}`], pageCount: 1, warnings: [],
  };
  const dir = await mkdtemp(join(tmpdir(), "talkhint-document-"));
  try {
    const path = join(dir, "input.pdf");
    await writeFile(path, bytes, { mode: 0o600 });
    // No shell, user filenames, passwords, network URLs or unbounded raster size.
    const info = await run("prlimit", ["--as=536870912", "--cpu=25", "--", "pdfinfo", path],
      { timeout: 8000, maxBuffer: 128_000 });
    const count = Number(info.stdout.match(/^Pages:\s+(\d+)/m)?.[1]);
    if (!Number.isSafeInteger(count) || count < 1) throw new ChatError("DOCUMENT_PDF_INVALID", 422);
    if (count > MAX_DOC_PAGES) throw new ChatError("DOCUMENT_PAGE_LIMIT", 422);
    await run("prlimit", ["--as=536870912", "--cpu=25", "--", "pdftoppm", "-png", "-f", "1", "-l", String(count), "-r", "120",
      "-scale-to", "1800", path, join(dir, "page")],
    { timeout: 25_000, maxBuffer: 128_000 });
    const names = sortedPageNames(await readdir(dir));
    if (names.length !== count) throw new ChatError("DOCUMENT_PDF_INCOMPLETE", 422);
    const images: string[] = [];
    for (const name of names) {
      const file = join(dir, name);
      if ((await stat(file)).size > 12_000_000) throw new ChatError("DOCUMENT_IMAGE_LIMIT", 422);
      images.push(`data:image/jpeg;base64,${(await photo(await readFile(file))).toString("base64")}`);
    }
    return { images, pageCount: count, warnings: [] };
  } catch (e) {
    if (e instanceof ChatError) throw e;
    throw new ChatError("DOCUMENT_PDF_PREPARATION_FAILED", 422);
  } finally { await rm(dir, { recursive: true, force: true }); }
}

export async function getPdfPageCount(bytes: Buffer): Promise<number> {
  if (!bytes.length || bytes.length > MAX_CHUNKED_PDF_BYTES) throw new ChatError("DOCUMENT_SIZE_LIMIT", 413);
  if (bytes.subarray(0, 5).toString() !== "%PDF-") throw new ChatError("DOCUMENT_MIME_INVALID", 415);
  const dir = await mkdtemp(join(tmpdir(), "talkhint-pdfinfo-"));
  try {
    const path = join(dir, "input.pdf");
    await writeFile(path, bytes, { mode: 0o600 });
    const info = await run("prlimit", ["--as=536870912", "--cpu=25", "--", "pdfinfo", path],
      { timeout: 8000, maxBuffer: 128_000 });
    const count = Number(info.stdout.match(/^Pages:\s+(\d+)/m)?.[1]);
    if (!Number.isSafeInteger(count) || count < 1) throw new ChatError("DOCUMENT_PDF_INVALID", 422);
    if (count > MAX_CHUNKED_PDF_PAGES) throw new ChatError("DOCUMENT_PAGE_LIMIT", 422);
    return count;
  } catch (e) {
    if (e instanceof ChatError) throw e;
    throw new ChatError("DOCUMENT_PDF_PREPARATION_FAILED", 422);
  } finally { await rm(dir, { recursive: true, force: true }); }
}

export async function preparePdfPageRange(bytes: Buffer, startPage: number, endPage: number): Promise<PreparedDocument> {
  if (!bytes.length || bytes.length > MAX_CHUNKED_PDF_BYTES) throw new ChatError("DOCUMENT_SIZE_LIMIT", 413);
  if (bytes.subarray(0, 5).toString() !== "%PDF-") throw new ChatError("DOCUMENT_MIME_INVALID", 415);
  const count = endPage - startPage + 1;
  if (!Number.isSafeInteger(startPage) || !Number.isSafeInteger(endPage) || startPage < 1 || count < 1 || count > MAX_DOC_PAGES)
    throw new ChatError("DOCUMENT_PAGE_LIMIT", 422);
  const dir = await mkdtemp(join(tmpdir(), "talkhint-pdfchunk-"));
  try {
    const path = join(dir, "input.pdf");
    await writeFile(path, bytes, { mode: 0o600 });
    await run("prlimit", ["--as=536870912", "--cpu=25", "--", "pdftoppm", "-png",
      "-f", String(startPage), "-l", String(endPage), "-r", "120", "-scale-to", "1800", path, join(dir, "page")],
    { timeout: 25_000, maxBuffer: 128_000 });
    const names = sortedPageNames(await readdir(dir));
    if (names.length !== count) throw new ChatError("DOCUMENT_PDF_INCOMPLETE", 422);
    const images: string[] = [];
    for (const name of names) {
      const file = join(dir, name);
      if ((await stat(file)).size > 12_000_000) throw new ChatError("DOCUMENT_IMAGE_LIMIT", 422);
      images.push(`data:image/jpeg;base64,${(await photo(await readFile(file))).toString("base64")}`);
    }
    return { images, pageCount: count, warnings: [] };
  } catch (e) {
    if (e instanceof ChatError) throw e;
    throw new ChatError("DOCUMENT_PDF_PREPARATION_FAILED", 422);
  } finally { await rm(dir, { recursive: true, force: true }); }
}
