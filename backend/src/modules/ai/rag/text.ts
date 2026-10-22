import { createHash } from "node:crypto";

/**
 * Chunking and text normalisation for the RAG ingestion pipeline.
 *
 * Kept small and dependency-free on purpose: the chunker is the one piece of
 * logic that must behave identically across the Prisma and memory adapters,
 * and importing a tokeniser library here would also pull the tokeniser into
 * the test runtime for nothing.
 *
 * The chunker is paragraph-aware rather than fixed-width: paragraph breaks
 * ("\n\n") are honoured when they fall near the target boundary, so a chunk
 * does not end in the middle of a sentence when a natural break was a few
 * tokens away. Sentence-level splitting is left to a later iteration — a
 * SOP's reader cares about ideas sitting together, not about English prose
 * rules, and a Portuguese SOP is not well served by an English sentence
 * tokeniser anyway.
 */

export interface ChunkingOptions {
  /** Target chunk size, in characters. 300-800 tokens ≈ 1200-3200 chars. */
  chunkSize: number;
  /** How many characters each chunk re-visits from the previous one. */
  overlap: number;
}

export interface Chunk {
  /** 0-based index in the source document. Used both for ordering and for citation. */
  index: number;
  content: string;
  /** Byte offset in the normalised source, for debugging and future re-ranking. */
  start: number;
  end: number;
  /** Rough token count estimate (chars/4), surfaced to the UI and to retrieval telemetry. */
  tokenCount: number;
}

/**
 * Normalises an uploaded document to a single, canonical representation.
 *
 * Three steps, in order:
 *
 *   - Normalise line endings so `\r\n` and `\r` collapse to `\n`. Uploaded
 *     files from Windows show up with the former; macOS text pasted into a
 *     browser occasionally shows up with the latter. Both would hash to a
 *     different content hash from the same text saved from Linux, which
 *     would defeat idempotent re-upload.
 *   - Collapse runs of blank lines to exactly two newlines, so that the
 *     paragraph-aware chunker can rely on `\n\n` as the paragraph boundary.
 *   - Trim trailing whitespace on each line, because an editor that saves
 *     with trailing spaces otherwise bleeds that into every chunk and the
 *     content hash.
 *
 * The result is what the content hash is computed over, so two uploads that
 * only differ in line endings or incidental whitespace collapse to one row.
 */
export function normaliseContent(input: string): string {
  const unified = input.replace(/\r\n?/g, "\n");
  const trimmed = unified
    .split("\n")
    .map((line) => line.replace(/[\t ]+$/u, ""))
    .join("\n");
  return trimmed.replace(/\n{3,}/g, "\n\n").trim();
}

/**
 * Deterministic SHA-256 digest over the normalised text.
 *
 * Scoped to the normalised form so the two documents a human would describe
 * as "the same" also collapse to the same row: idempotent upload is the
 * entire reason the hash exists.
 */
export function contentHash(input: string): string {
  return createHash("sha256").update(input, "utf8").digest("hex");
}

/**
 * Produces chunks respecting the configured size and overlap.
 *
 * Algorithm, deliberately simple:
 *
 *   1. Normalise the text.
 *   2. Scan forward in `chunkSize` steps.
 *   3. Within the last ~20% of each chunk, if a paragraph break ("\n\n") is
 *      visible, cut there instead — a chunk ending on a paragraph boundary
 *      preserves the idea the paragraph was about and makes the next chunk
 *      start on something a reader can orient on.
 *   4. The next chunk starts `overlap` characters before the previous
 *      chunk's end, clipped to a sensible lower bound — overlap must be
 *      strictly less than chunkSize or the loop never advances.
 *
 * Returns an empty array for an empty document. Callers must treat zero
 * chunks as an operator error and surface it, not as a successful indexing.
 */
export function chunkText(input: string, options: ChunkingOptions): Chunk[] {
  if (options.overlap >= options.chunkSize) {
    throw new Error(
      `Invalid chunking options: overlap (${options.overlap}) must be smaller than chunkSize (${options.chunkSize}).`,
    );
  }

  const normalised = normaliseContent(input);
  if (normalised.length === 0) return [];

  const chunks: Chunk[] = [];
  let cursor = 0;
  let index = 0;
  const searchWindow = Math.floor(options.chunkSize * 0.2);

  while (cursor < normalised.length) {
    const naiveEnd = Math.min(cursor + options.chunkSize, normalised.length);

    // Look for a paragraph break in the last 20% of this chunk. If found,
    // cut there — a chunk that ends on a boundary a human would recognise
    // reads much better in both the citation and the next chunk's start.
    let actualEnd = naiveEnd;
    if (actualEnd < normalised.length) {
      const paragraphStart = naiveEnd - searchWindow;
      const boundary = normalised.lastIndexOf("\n\n", naiveEnd);
      if (boundary > cursor && boundary > paragraphStart) {
        actualEnd = boundary;
      }
    }

    const content = normalised.slice(cursor, actualEnd).trim();
    if (content.length > 0) {
      chunks.push({
        index,
        content,
        start: cursor,
        end: actualEnd,
        tokenCount: estimateTokens(content),
      });
      index += 1;
    }

    if (actualEnd >= normalised.length) break;

    // Step forward, re-reading `overlap` characters so an idea that falls on
    // a boundary stays addressable from the chunk on either side.
    const nextCursor = actualEnd - options.overlap;
    // The guard protects against the pathological case of a tiny document
    // where the overlap pushes us back on top of ourselves — the loop would
    // otherwise emit the same chunk forever.
    cursor = nextCursor > cursor ? nextCursor : actualEnd;
  }

  return chunks;
}

/**
 * Rough estimate: 1 token ≈ 4 characters in European languages.
 *
 * The exact tokeniser depends on the model and the real figure is only known
 * after a tokeniser pass. This estimate is good enough for budgeting the
 * prompt window and reporting back to the operator; nothing in the pipeline
 * uses it as ground truth.
 */
export function estimateTokens(text: string): number {
  if (text.length === 0) return 0;
  return Math.max(1, Math.ceil(text.length / 4));
}
