import { describe, expect, it } from "vitest";

import { scoreFaithfulness } from "./faithfulness";

const CHUNKS = [
  { title: "SOP Faturação", chunkIndex: 0, content: "O prazo de faturação é 5 dias." },
  { title: "SOP Faturação", chunkIndex: 1, content: "Escalamento ao gestor ao dia 6." },
];

describe("scoreFaithfulness", () => {
  it("scores 1 when every citation matches a retrieved chunk", () => {
    const score = scoreFaithfulness(
      "O prazo é 5 dias [SOP Faturação, §0] e depois escala [SOP Faturação, §1].",
      CHUNKS,
    );
    expect(score.faithfulness).toBe(1);
    expect(score.invented).toHaveLength(0);
  });

  it("scores below 1 when the answer invents a source", () => {
    const score = scoreFaithfulness(
      "Segundo o manual secreto [Manual Secreto, §9], está tudo bem.",
      CHUNKS,
    );
    expect(score.faithfulness).toBe(0);
    expect(score.invented).toEqual(["[Manual Secreto, §9]"]);
  });

  it("treats an answer with no citations as vacuously faithful", () => {
    const score = scoreFaithfulness("Não encontrei nada na base de conhecimento.", CHUNKS);
    expect(score.faithfulness).toBe(1);
    expect(score.cited).toBe(0);
  });
});
