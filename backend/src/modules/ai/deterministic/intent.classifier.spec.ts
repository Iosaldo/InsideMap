import { describe, expect, it } from "vitest";

import { classifyIntent, foldPt, lastUserText, type DeterministicIntent } from "./intent.classifier";

/**
 * Small golden set in European Portuguese. The classifier is the whole
 * "brain" of the no-LLM path, so a wrong intent either invents an answer
 * or hides a real one behind the menu.
 */
const GOLDEN: Array<{ query: string; intent: DeterministicIntent }> = [
  { query: "Que processos estão em risco de SLA?", intent: "risco_sla" },
  { query: "Qual é o cumprimento do SLA do checkout?", intent: "risco_sla" },
  { query: "Há incumprimento de SLA?", intent: "risco_sla" },
  { query: "Como está a saúde operacional?", intent: "saude" },
  { query: "Qual é o estado de saúde da organização?", intent: "saude" },
  { query: "Como estamos hoje?", intent: "saude" },
  { query: "Que sinais críticos tenho?", intent: "sinais_criticos" },
  { query: "Mostra os sinais ativos", intent: "sinais_criticos" },
  { query: "O que é que está mal?", intent: "sinais_criticos" },
  { query: "Qual é a previsão de volume para a próxima hora?", intent: "previsao" },
  { query: "Quantos eventos esperamos a seguir?", intent: "previsao" },
  { query: "Há anomalias no volume?", intent: "anomalias" },
  { query: "Pontos anómalos recentes", intent: "anomalias" },
  { query: "Qual é o procedimento de reembolso?", intent: "procedimento_sop" },
  { query: "O que diz o SOP de incidentes?", intent: "procedimento_sop" },
  { query: "Onde está a política de refund?", intent: "procedimento_sop" },
  { query: "Conta-me uma piada", intent: "desconhecido" },
  { query: "Qual é a capital de Portugal?", intent: "desconhecido" },
  { query: "olá", intent: "desconhecido" },
];

describe("classifyIntent — golden set pt-PT", () => {
  it.each(GOLDEN)("$query → $intent", ({ query, intent }) => {
    expect(classifyIntent(query)).toBe(intent);
  });

  it("folds diacritics so saúde and saude match the same rule", () => {
    expect(foldPt("Saúde")).toBe("saude");
    expect(classifyIntent("saude operacional")).toBe("saude");
  });

  it("prefers SOP over risco when a policy question mentions risk", () => {
    expect(classifyIntent("Qual é a política de risco de crédito?")).toBe("procedimento_sop");
  });

  it("returns desconhecido for empty input", () => {
    expect(classifyIntent("   ")).toBe("desconhecido");
  });
});

describe("lastUserText", () => {
  it("reads the last user message, ignoring assistant turns", () => {
    expect(
      lastUserText([
        { role: "user", content: "olá" },
        { role: "assistant", content: "menu" },
        { role: "user", content: "Como está a saúde operacional?" },
      ]),
    ).toBe("Como está a saúde operacional?");
  });
});
