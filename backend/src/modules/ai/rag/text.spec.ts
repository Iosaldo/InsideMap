import { describe, expect, it } from "vitest";

import { chunkText, contentHash, estimateTokens, normaliseContent } from "./text";

/**
 * The chunker is one of the two pieces of RAG logic that must behave the
 * same across Prisma and memory adapters (the other is the hybrid search's
 * weighting). These tests pin that behaviour independently of either
 * repository, so a regression here surfaces before it reaches ingestion.
 */

describe("normaliseContent", () => {
  it("collapses CRLF, trims trailing whitespace, and limits blank-line runs", () => {
    const raw = ["Alpha  ", "", "", "", "Beta\t"].join("\r\n");
    expect(normaliseContent(raw)).toBe("Alpha\n\nBeta");
  });

  it("is idempotent on an already-normalised body", () => {
    const already = "Alpha\n\nBeta";
    expect(normaliseContent(already)).toBe(already);
    expect(normaliseContent(normaliseContent(already))).toBe(already);
  });

  it("returns an empty string for whitespace-only input", () => {
    expect(normaliseContent("  \r\n\t  \n  ")).toBe("");
  });
});

describe("contentHash", () => {
  it("matches on documents that only differ by line endings or trailing whitespace", () => {
    const a = "Procedimento A \r\n\r\nPasso 1  \r\n";
    const b = "Procedimento A\n\nPasso 1";
    expect(contentHash(normaliseContent(a))).toBe(contentHash(normaliseContent(b)));
  });

  it("differs for genuinely different content", () => {
    expect(contentHash("Alpha")).not.toBe(contentHash("Beta"));
  });
});

describe("chunkText", () => {
  it("returns zero chunks for empty input", () => {
    expect(chunkText("", { chunkSize: 100, overlap: 10 })).toHaveLength(0);
  });

  it("rejects overlap >= chunkSize", () => {
    expect(() => chunkText("x", { chunkSize: 10, overlap: 10 })).toThrow(/smaller/);
  });

  it("prefers paragraph boundaries when one falls in the last 20% of the chunk", () => {
    const paragraph = "A".repeat(90);
    // Paragraph of 90 chars, blank line, another of 90. With chunkSize=100
    // and overlap=10, the first boundary (chars 90-92) falls inside the
    // search window and should be chosen over the naive 100-char cut.
    const text = `${paragraph}\n\n${paragraph}`;
    const chunks = chunkText(text, { chunkSize: 100, overlap: 10 });
    expect(chunks.length).toBeGreaterThanOrEqual(2);
    // First chunk should be just the first paragraph, not spilling into the
    // second: a cut at the paragraph break beats a mid-paragraph cut when
    // the break is within the window.
    expect(chunks[0]!.content).toBe(paragraph);
  });

  it("produces overlapping chunks so an idea that straddles a boundary stays addressable", () => {
    const text = "A".repeat(500);
    const chunks = chunkText(text, { chunkSize: 100, overlap: 20 });

    expect(chunks.length).toBeGreaterThan(1);
    for (let i = 1; i < chunks.length; i += 1) {
      // The next chunk's start must be behind the previous chunk's end by
      // roughly `overlap` characters — the loop otherwise would never
      // re-visit anything, defeating the point of overlap.
      expect(chunks[i]!.start).toBeLessThan(chunks[i - 1]!.end);
    }
  });

  it("assigns strictly increasing indexes", () => {
    const text = Array(50).fill("Short paragraph.").join("\n\n");
    const chunks = chunkText(text, { chunkSize: 60, overlap: 10 });
    for (let i = 0; i < chunks.length; i += 1) {
      expect(chunks[i]!.index).toBe(i);
    }
  });

  it("terminates for pathological inputs where overlap would cause a loop", () => {
    // One very long paragraph with no breaks: the paragraph-aware cut cannot
    // find a boundary and we must still make progress.
    const text = "x".repeat(2_000);
    const chunks = chunkText(text, { chunkSize: 100, overlap: 90 });
    expect(chunks.length).toBeGreaterThan(0);
    expect(chunks[chunks.length - 1]!.end).toBe(text.length);
  });
});

describe("estimateTokens", () => {
  it("returns zero for empty text and at least one token for any content", () => {
    expect(estimateTokens("")).toBe(0);
    expect(estimateTokens("a")).toBeGreaterThanOrEqual(1);
  });

  it("scales roughly linearly with length", () => {
    const short = estimateTokens("abcd");
    const long = estimateTokens("abcd".repeat(100));
    expect(long).toBeGreaterThan(short * 50);
  });
});
