/**
 * Rule-based pt-PT intent classifier for the no-LLM responder.
 *
 * Keywords and regular expressions only — no model, no embeddings, no
 * invented categories. Unrecognised text returns `desconhecido` so the
 * responder can show a menu instead of fabricating an answer.
 */

export type DeterministicIntent =
  | "risco_sla"
  | "saude"
  | "sinais_criticos"
  | "previsao"
  | "anomalias"
  | "procedimento_sop"
  | "desconhecido";

interface IntentRule {
  intent: Exclude<DeterministicIntent, "desconhecido">;
  patterns: RegExp[];
}

/**
 * More specific intents are listed first so a SOP question that happens to
 * mention "risco" still classifies as procedimento, not as SLA.
 */
const RULES: IntentRule[] = [
  {
    intent: "procedimento_sop",
    patterns: [
      /\b(sop|sops)\b/,
      /\bprocedimento/,
      /\bpolitica/,
      /\brunbook/,
      /\bdocumenta/,
      /\bbase de conhecimento/,
      /\bcomo (se )?faz(emos|er)\b/,
      /\bo que (diz|dizem) (o|a|os|as) (sop|procedimento|politica|runbook)/,
    ],
  },
  {
    intent: "previsao",
    patterns: [
      /\bprevis/,
      /\bforecast/,
      /\bvolume esperado/,
      /\beventos esperad/,
      /\bproxima(s)? hora/,
      /\bproximo(s)? (intervalo|bucket|periodo)/,
      /\bquantos eventos (vamos |iremos )?esper/,
      /\bhorizonte\b/,
    ],
  },
  {
    intent: "anomalias",
    patterns: [
      /\banomal/,
      /\boutlier/,
      /\bdesvio(s)? anomal/,
      /\bpontos anomal/,
      /\bisola[cç][aã]o\b/,
    ],
  },
  {
    intent: "risco_sla",
    patterns: [
      /\bsla\b/,
      /\brisco(s)?\b/,
      /\bincumprimento/,
      /\bcumprimento (do |de )?sla/,
      /\bem risco\b/,
    ],
  },
  {
    intent: "sinais_criticos",
    patterns: [
      /\bsina(?:l|is)\b/,
      /\balerta(s)?\b/,
      /\bcritico(s)?\b/,
      /\bo que (e que )?est[aá] (mal|errado)/,
      /\bque (e que )?se passa\b/,
    ],
  },
  {
    intent: "saude",
    patterns: [
      /\bsaude\b/,
      /\bestado operacional/,
      /\bcomo estamos\b/,
      /\bhealth( score)?\b/,
      /\bpontua[cç][aã]o (de saude|operacional)/,
    ],
  },
];

/** Lower-case, strip combining marks so "saúde" and "saude" match the same rule. */
export function foldPt(text: string): string {
  return text
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .toLowerCase();
}

export function classifyIntent(text: string): DeterministicIntent {
  const folded = foldPt(text);
  if (folded.trim().length === 0) return "desconhecido";

  for (const rule of RULES) {
    if (rule.patterns.some((pattern) => pattern.test(folded))) {
      return rule.intent;
    }
  }
  return "desconhecido";
}

export function lastUserText(messages: ReadonlyArray<{ role: string; content: string | null }>): string {
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index];
    if (message?.role === "user" && typeof message.content === "string" && message.content.trim().length > 0) {
      return message.content;
    }
  }
  return "";
}
