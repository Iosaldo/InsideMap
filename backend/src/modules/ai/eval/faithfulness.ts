/**
 * Ragas-style faithfulness without an LLM-as-judge.
 *
 * A full Ragas run needs a generator model, which CI does not have. The
 * property we actually care about — "the answer does not invent sources" —
 * is checkable: every `[title, §n]` citation in the answer must match a
 * retrieved chunk. Promptfoo (see `backend/eval/promptfoo.yaml`) covers the
 * live-model path when an operator has Ollama up.
 */

export interface RetrievedChunk {
  title: string;
  chunkIndex: number;
  content: string;
}

export interface FaithfulnessScore {
  /** 1 when every citation matches a retrieved chunk, else 0. */
  faithfulness: number;
  cited: number;
  supported: number;
  invented: string[];
}

const CITATION_RE = /\[([^,\]]+),\s*§\s*(\d+)\]/g;

export function scoreFaithfulness(answer: string, chunks: readonly RetrievedChunk[]): FaithfulnessScore {
  const cited: Array<{ title: string; chunkIndex: number; raw: string }> = [];
  CITATION_RE.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = CITATION_RE.exec(answer)) !== null) {
    cited.push({
      title: match[1]!.trim(),
      chunkIndex: Number(match[2]),
      raw: match[0],
    });
  }

  if (cited.length === 0) {
    return { faithfulness: 1, cited: 0, supported: 0, invented: [] };
  }

  const invented: string[] = [];
  let supported = 0;
  for (const citation of cited) {
    const ok = chunks.some(
      (chunk) =>
        chunk.chunkIndex === citation.chunkIndex &&
        namesMatch(chunk.title, citation.title),
    );
    if (ok) supported += 1;
    else invented.push(citation.raw);
  }

  return {
    faithfulness: invented.length === 0 ? 1 : supported / cited.length,
    cited: cited.length,
    supported,
    invented,
  };
}

function namesMatch(left: string, right: string): boolean {
  return normalise(left) === normalise(right);
}

function normalise(value: string): string {
  return value.trim().toLowerCase().replace(/\s+/g, " ");
}
