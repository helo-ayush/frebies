import { EncryptedPDFError, PDFDocument } from "pdf-lib";
import { saveToBlob } from "../jobs/save-blob";
import { looksLocked } from "../locked";
import { isTooBig, TOO_BIG_TO_SPLIT } from "../too-big";

export type SplitOutput = {
  name: string;
  blob: Blob;
  size: number;
  /** CRC-32 of the file, for the ZIP download. */
  crc: number;
  /** 1-based source pages, in output order. */
  pages: number[];
};

export class SplitError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "SplitError";
  }
}

export class SplitCancelled extends Error {
  constructor() {
    super("Split cancelled");
    this.name = "SplitCancelled";
  }
}

/** Lets the page draw between files when this runs on it; a worker has no page to keep moving. */
function yieldToUi() {
  if (typeof document === "undefined") return Promise.resolve();
  return new Promise<void>((resolve) => {
    setTimeout(resolve, 0);
  });
}

function safe<T>(read: () => T | undefined): T | undefined {
  try {
    return read();
  } catch {
    return undefined;
  }
}

/**
 * Splits a PDF into one document per page group, entirely in the browser (off the page, in a worker).
 * Pages are copied, not re-rendered, so text, links and image quality survive. Each finished file is
 * handed over as soon as it is written, as a Blob, so the parts never pile up in memory.
 */
export async function splitPdf(
  file: Blob,
  groups: { name: string; pages: number[] }[],
  options: { keepMetadata: boolean },
  onOutput: (output: SplitOutput, done: number, total: number) => void,
  shouldCancel?: () => boolean,
): Promise<number> {
  let source: PDFDocument;
  try {
    source = await PDFDocument.load(await file.arrayBuffer(), { updateMetadata: false, parseSpeed: Infinity });
  } catch (error) {
    if (error instanceof EncryptedPDFError || (await looksLocked(file))) {
      throw new SplitError("This PDF is password-protected. Remove the password, then try again.");
    }
    if (isTooBig(error)) throw new SplitError(TOO_BIG_TO_SPLIT);
    throw new SplitError("This file could not be read as a PDF. It may be damaged.");
  }

  const total = source.getPageCount();
  const title = options.keepMetadata ? safe(() => source.getTitle()) : undefined;
  const author = options.keepMetadata ? safe(() => source.getAuthor()) : undefined;
  const subject = options.keepMetadata ? safe(() => source.getSubject()) : undefined;
  const keywords = options.keepMetadata ? safe(() => source.getKeywords()) : undefined;
  const created = options.keepMetadata ? safe(() => source.getCreationDate()) : undefined;
  let made = 0;

  for (let index = 0; index < groups.length; index += 1) {
    if (shouldCancel?.()) throw new SplitCancelled();
    const group = groups[index];
    const indices = group.pages.filter((page) => page >= 1 && page <= total).map((page) => page - 1);
    if (indices.length === 0) continue;

    try {
      const target = await PDFDocument.create();
      const copied = await target.copyPages(source, indices);
      copied.forEach((page) => target.addPage(page));
      if (title) target.setTitle(title);
      if (author) target.setAuthor(author);
      if (subject) target.setSubject(subject);
      if (keywords) target.setKeywords([keywords]);
      if (created) target.setCreationDate(created);
      target.setProducer("frebies");

      const { blob, size, crc } = await saveToBlob(target, { useObjectStreams: true, withCrc: true });
      made += 1;
      onOutput({ name: group.name, blob, size, crc, pages: indices.map((value) => value + 1) }, index + 1, groups.length);
    } catch (error) {
      if (isTooBig(error)) throw new SplitError(TOO_BIG_TO_SPLIT);
      throw new SplitError(`${group.name} could not be made. The file may be damaged.`);
    }
    await yieldToUi();
  }

  if (made === 0) throw new SplitError("Pick at least one page to split out.");
  return made;
}
