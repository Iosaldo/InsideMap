import type { DeterministicIntent } from "./intent.classifier";
import {
  asArray,
  asRecord,
  formatMetric,
  formatUnknownReason,
  isUnknownValue,
  toolErrorMessage,
} from "./format";

const MAX_ITEMS = 8;

export const INTENT_MENU_TEXT = [
  "Não reconheci este pedido. Posso responder, com os dados desta organização, sobre:",
  "",
  "• risco e SLA dos processos",
  "• saúde operacional",
  "• sinais críticos ou ativos",
  "• previsão de volume de eventos",
  "• anomalias",
  "• procedimentos e SOPs (base de conhecimento)",
  "",
  "Reformule a pergunta em torno de um destes temas. Não invento números nem texto.",
].join("\n");

const UNKNOWN_NOT_ZERO =
  "Não interpreto valores desconhecidos ou em falta como 0 nem como «saudável».";

export function renderMenu(): string {
  return INTENT_MENU_TEXT;
}

export function renderRagDisabled(): string {
  return "A base de conhecimento (RAG) não está ligada nesta instalação, por isso não posso citar procedimentos. Não invento o conteúdo de SOPs.";
}

export function renderToolMissing(intent: DeterministicIntent): string {
  return `Não há ferramentas disponíveis para responder a «${intentLabel(intent)}» nesta instalação. Não invento a resposta.`;
}

export function renderHealth(parsed: unknown): string {
  const error = toolErrorMessage(parsed);
  if (error) return `Não consegui obter a saúde operacional: ${error}`;

  const health = asRecord(parsed);
  if (!health) return "Não consegui ler a saúde operacional. Não invento a pontuação.";

  const status = isUnknownValue(health.status) ? "unknown" : String(health.status);
  const score = formatMetric(health.score);
  const reason = health.unknownReason;

  if (status === "unknown" || score === "desconhecido") {
    return [
      `A saúde operacional desta organização é desconhecida (pontuação desconhecida/100).`,
      `Motivo: ${formatUnknownReason(reason)}.`,
      UNKNOWN_NOT_ZERO,
    ].join(" ");
  }

  const label = typeof health.statusLabel === "string" ? health.statusLabel : status;
  return `Saúde operacional: ${label} (pontuação ${score}/100).`;
}

export function renderSignals(parsed: unknown): string {
  const error = toolErrorMessage(parsed);
  if (error) return `Não consegui listar os sinais: ${error}`;

  const payload = asRecord(parsed);
  const signals = asArray(payload?.signals);
  if (signals.length === 0) {
    return "Não há sinais ativos ou reconhecidos neste momento.";
  }

  const lines = [`Há ${signals.length} sinal(is) ativo(s) ou reconhecido(s):`];
  for (const item of signals.slice(0, MAX_ITEMS)) {
    const signal = asRecord(item);
    if (!signal) continue;
    const id = String(signal.id ?? "desconhecido");
    const title = typeof signal.title === "string" ? signal.title : "sem título";
    const severity = typeof signal.severity === "string" ? signal.severity : "desconhecida";
    const state = typeof signal.state === "string" ? signal.state : "desconhecido";
    const process = typeof signal.processName === "string" ? ` · processo ${signal.processName}` : "";
    const summary = typeof signal.summary === "string" ? ` — ${signal.summary}` : "";
    lines.push(`- [${id}] ${title} (${severity}, ${state}${process})${summary}`);
  }
  if (signals.length > MAX_ITEMS) {
    lines.push(`… e mais ${signals.length - MAX_ITEMS} sinal(is).`);
  }
  return lines.join("\n");
}

export function renderRisco(input: {
  processes: unknown;
  signals: unknown;
  risks: Array<{ processId: string; parsed: unknown }>;
}): string {
  const parts: string[] = ["Risco e SLA, a partir das ferramentas de leitura:"];

  const processError = toolErrorMessage(input.processes);
  if (processError) {
    parts.push(`Processos: ${processError}`);
  } else {
    const payload = asRecord(input.processes);
    const processes = asArray(payload?.processes);
    if (processes.length === 0) {
      parts.push("Não há processos configurados nesta organização.");
    } else {
      parts.push("Processos:");
      for (const item of processes.slice(0, MAX_ITEMS)) {
        const process = asRecord(item);
        if (!process) continue;
        parts.push(`- ${formatProcessLine(process)}`);
      }
    }
  }

  parts.push("", renderSignals(input.signals));

  if (input.risks.length > 0) {
    parts.push("", "Snapshots de risco de SLA:");
    for (const risk of input.risks) {
      parts.push(`- ${formatMlSnapshot(risk.processId, risk.parsed)}`);
    }
  }

  parts.push("", UNKNOWN_NOT_ZERO);
  return parts.join("\n");
}

export function renderPrevisao(input: { forecast: unknown | null; volume: unknown | null }): string {
  if (input.forecast) {
    const error = toolErrorMessage(input.forecast);
    if (error) {
      const volumeNote = input.volume ? `\n\n${renderVolumeFallback(input.volume)}` : "";
      return `Não há previsão disponível: ${error}${volumeNote}`;
    }
    return renderForecastSnapshot(input.forecast);
  }

  if (input.volume) {
    return [
      "A camada preditiva (ML) não está ligada, por isso não há forecast com intervalo de previsão.",
      renderVolumeFallback(input.volume),
      "Não invento uma previsão.",
    ].join("\n");
  }

  return "Não há ferramenta de previsão nem de volume de eventos disponível. Não invento números.";
}

export function renderAnomalias(input: { anomalies: unknown | null; signals: unknown | null }): string {
  if (input.anomalies) {
    const error = toolErrorMessage(input.anomalies);
    if (error) {
      const signalNote = input.signals ? `\n\nSinais (substituto, sem snapshot de ML):\n${renderSignals(input.signals)}` : "";
      return `Não há snapshot de anomalias: ${error}${signalNote}`;
    }
    return renderAnomalySnapshot(input.anomalies);
  }

  if (input.signals) {
    return [
      "A camada preditiva (ML) não está ligada, por isso não há pontos anómalos de IsolationForest.",
      "Sinais detetados (camada determinística, não é um modelo de ML):",
      renderSignals(input.signals),
      "Não invento anomalias.",
    ].join("\n");
  }

  return "Não há ferramenta de anomalias nem de sinais disponível. Não invento a resposta.";
}

export function renderSop(parsed: unknown): string {
  const error = toolErrorMessage(parsed);
  if (error) return `Não consegui pesquisar a base de conhecimento: ${error}`;

  const payload = asRecord(parsed);
  if (!payload) return "Não consegui ler os trechos da base de conhecimento. Não invento procedimentos.";

  const chunks = asArray(payload.chunks);
  const retrieval = payload.retrieval === "lexical" ? "lexical" : "hybrid";
  const lexicalNote =
    retrieval === "lexical"
      ? " Pesquisa só lexical — os embeddings estavam indisponíveis."
      : "";

  if (chunks.length === 0) {
    return `Não encontrei trechos na base de conhecimento para esta pergunta.${lexicalNote} Reformule ou carregue a documentação pertinente. Não invento o conteúdo de SOPs.`;
  }

  const lines = [`Trechos da base de conhecimento:${lexicalNote}`];
  for (const item of chunks.slice(0, MAX_ITEMS)) {
    const chunk = asRecord(item);
    if (!chunk) continue;
    const title = typeof chunk.documentTitle === "string" ? chunk.documentTitle : "Documento sem título";
    const index = isUnknownValue(chunk.chunkIndex) ? "?" : String(chunk.chunkIndex);
    const content = typeof chunk.content === "string" ? chunk.content.trim() : "";
    lines.push("", content.length > 0 ? content : "(trecho vazio)", `[${title}, §${index}]`);
  }
  return lines.join("\n");
}

function formatProcessLine(process: Record<string, unknown>): string {
  const id = String(process.id ?? "desconhecido");
  const name = typeof process.name === "string" ? process.name : "sem nome";
  const status = isUnknownValue(process.status) ? "desconhecido" : String(process.status);
  const sla = formatMetric(process.slaCompliancePct, "%");
  const health = formatMetric(process.healthScore);
  const errorRate = formatMetric(process.errorRatePct, "%");
  const unknown =
    status === "desconhecido" || status === "unknown" || health === "desconhecido"
      ? ` motivo: ${formatUnknownReason(process.unknownReason)}.`
      : "";
  return `[${id}] ${name} — estado ${status}; saúde ${health}; cumprimento de SLA ${sla}; taxa de erro ${errorRate}.${unknown}`;
}

function formatMlSnapshot(processId: string, parsed: unknown): string {
  const error = toolErrorMessage(parsed);
  if (error) return `[${processId}] ${error}`;

  const payload = asRecord(parsed);
  if (!payload) return `[${processId}] snapshot ilegível`;

  const risk = formatMetric(payload.aggregateRisk);
  const citation = citationFrom(payload);
  return `[${processId}] risco agregado ${risk}. ${citation}`;
}

function renderForecastSnapshot(parsed: unknown): string {
  const payload = asRecord(parsed)!;
  const points = asArray(payload.firstPoints);
  const citation = citationFrom(payload);
  if (points.length === 0) {
    return `Há um snapshot de previsão, mas sem pontos utilizáveis. ${citation} ${UNKNOWN_NOT_ZERO}`;
  }

  const lines = ["Previsão de volume de eventos (intervalo de 95%):"];
  for (const item of points.slice(0, 6)) {
    const point = asRecord(item);
    if (!point) continue;
    const when = formatTimestamp(point.bucketStartMs);
    const forecast = formatMetric(point.forecast);
    const lower = formatMetric(point.lower);
    const upper = formatMetric(point.upper);
    lines.push(`- ${when}: ${forecast} (intervalo ${lower}–${upper})`);
  }
  lines.push(citation, UNKNOWN_NOT_ZERO);
  return lines.join("\n");
}

function renderAnomalySnapshot(parsed: unknown): string {
  const payload = asRecord(parsed)!;
  const flagged = asArray(payload.flaggedAnomalies);
  const bucketCount = formatMetric(payload.bucketCount);
  const citation = citationFrom(payload);
  if (flagged.length === 0) {
    return `Snapshot de anomalias com ${bucketCount} intervalos; nenhum ponto sinalizado como anómalo. ${citation}`;
  }

  const lines = [`Pontos anómalos (${flagged.length} sinalizados; ${bucketCount} intervalos):`];
  for (const item of flagged.slice(0, MAX_ITEMS)) {
    const point = asRecord(item);
    if (!point) continue;
    const when = formatTimestamp(point.bucketStartMs);
    const observed = formatMetric(point.observed);
    const expected = formatMetric(point.expected);
    const sigma = formatMetric(point.deviationSigma);
    lines.push(`- ${when}: observado ${observed}, esperado ${expected}, desvio ${sigma}σ`);
  }
  lines.push(citation, UNKNOWN_NOT_ZERO);
  return lines.join("\n");
}

function renderVolumeFallback(parsed: unknown): string {
  const error = toolErrorMessage(parsed);
  if (error) return `Volume observado: ${error}`;
  const payload = asRecord(parsed);
  const buckets = asArray(payload?.buckets);
  if (buckets.length === 0) {
    return "Não há intervalos de volume observados na última janela (intervalos sem observações são omitidos, não reportados como zero).";
  }
  const last = asRecord(buckets[buckets.length - 1]);
  const total = formatMetric(last?.total);
  return `Último intervalo observado: total ${total} eventos (falhas ${formatMetric(last?.failures)}). Isto não é uma previsão.`;
}

function citationFrom(payload: Record<string, unknown>): string {
  if (typeof payload.citationHint === "string" && payload.citationHint.trim().length > 0) {
    return payload.citationHint;
  }
  const model = asRecord(payload.model);
  if (!model) return "Modelo e versão desconhecidos — não invento a citação.";
  const name = formatMetric(model.name);
  const version = formatMetric(model.version);
  const framework = formatMetric(model.framework);
  const computedAt = typeof payload.computedAt === "string" ? payload.computedAt : "instante desconhecido";
  return `Cite as "${name} ${version} (${framework})"; always quote the computedAt timestamp (${computedAt}).`;
}

function formatTimestamp(value: unknown): string {
  if (typeof value === "number" && Number.isFinite(value)) {
    return new Date(value).toISOString();
  }
  if (typeof value === "string" && value.trim().length > 0) return value;
  return "instante desconhecido";
}

function intentLabel(intent: DeterministicIntent): string {
  switch (intent) {
    case "risco_sla":
      return "risco/SLA";
    case "saude":
      return "saúde operacional";
    case "sinais_criticos":
      return "sinais críticos";
    case "previsao":
      return "previsão";
    case "anomalias":
      return "anomalias";
    case "procedimento_sop":
      return "procedimento/SOP";
    case "desconhecido":
      return "pedido não reconhecido";
  }
}
