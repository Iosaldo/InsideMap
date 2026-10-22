import { createHash } from "node:crypto";

/**
 * Local PII detector/redactor (Presidio-equivalent, no Python sidecar).
 *
 * Phase 5 of the local-AI plan asked for Microsoft Presidio before indexing
 * or logging. Pulling Presidio into CI would add a second Python runtime
 * next to the ML service and a model download; the entity set that actually
 * shows up in InsideMap prompts and SOPs is small and regular enough to
 * cover here with deterministic recognisers:
 *
 *   email, E.164 / Portuguese phone, NIF, NISS, IBAN, payment card (Luhn),
 *   IPv4, and labelled person names ("nome:", "chamo-me").
 *
 * Tokens are type-preserving (`[EMAIL]`, `[NIF]`, …) so a downstream model
 * still sees that *something* was there, without the identifier. The SHA-256
 * of the original text is kept separately for audit correlation.
 */

export type PiiEntityType =
  | "EMAIL"
  | "PHONE"
  | "NIF"
  | "NISS"
  | "IBAN"
  | "CREDIT_CARD"
  | "IP"
  | "PERSON";

export interface PiiEntity {
  type: PiiEntityType;
  start: number;
  end: number;
  /** The original span. Never written to logs by callers — only used to replace. */
  value: string;
}

export interface PiiRedaction {
  text: string;
  entities: PiiEntity[];
  /** SHA-256 hex of the input, so an audit row can correlate without storing it. */
  hash: string;
}

const EMAIL_RE = /\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b/gi;
const PHONE_RE = /(?<!\w)(?:\+351[\s.-]?)?(?:9\d{8}|2\d{8})(?!\w)/g;
const NIF_RE = /(?<!\d)\d{9}(?!\d)/g;
const NISS_RE = /(?<!\d)\d{11}(?!\d)/g;
const IBAN_RE = /\b[A-Z]{2}\d{2}[A-Z0-9]{10,30}\b/gi;
const CARD_RE = /(?<!\d)(?:\d[ -]?){13,19}(?!\d)/g;
const IPV4_RE = /\b(?:(?:25[0-5]|2[0-4]\d|1?\d?\d)\.){3}(?:25[0-5]|2[0-4]\d|1?\d?\d)\b/g;
const PERSON_RE = /\b(?:nome|chamo-me|chama-se|sr\.?|sra\.?)\s*[:-]?\s+([A-ZÁÉÍÓÚÂÊÔÃÕÀ][\p{L}'’-]+(?:\s+[A-ZÁÉÍÓÚÂÊÔÃÕÀ][\p{L}'’-]+){0,3})/giu;

export function hashPrompt(text: string): string {
  return createHash("sha256").update(text, "utf8").digest("hex");
}

export function detectPii(text: string): PiiEntity[] {
  const entities: PiiEntity[] = [];
  collect(text, EMAIL_RE, "EMAIL", entities);
  collect(text, PHONE_RE, "PHONE", entities, (value) => looksLikePhone(value));
  collect(text, IBAN_RE, "IBAN", entities, (value) => looksLikeIban(value));
  collect(text, CARD_RE, "CREDIT_CARD", entities, (value) => luhnOk(digitsOnly(value)));
  collect(text, IPV4_RE, "IP", entities);
  collect(text, NISS_RE, "NISS", entities);
  collect(text, NIF_RE, "NIF", entities, (value) => nifChecksum(value));
  collectPerson(text, entities);
  return mergeOverlaps(entities);
}

export function redactPii(text: string): PiiRedaction {
  const entities = detectPii(text);
  if (entities.length === 0) {
    return { text, entities, hash: hashPrompt(text) };
  }

  const sorted = [...entities].sort((a, b) => a.start - b.start);
  let cursor = 0;
  let out = "";
  for (const entity of sorted) {
    if (entity.start < cursor) continue;
    out += text.slice(cursor, entity.start);
    out += `[${entity.type}]`;
    cursor = entity.end;
  }
  out += text.slice(cursor);
  return { text: out, entities: sorted, hash: hashPrompt(text) };
}

export function redactPiiIfEnabled(text: string, enabled: boolean): PiiRedaction {
  if (!enabled) {
    return { text, entities: [], hash: hashPrompt(text) };
  }
  return redactPii(text);
}

function collect(
  text: string,
  pattern: RegExp,
  type: PiiEntityType,
  into: PiiEntity[],
  accept: (value: string) => boolean = () => true,
): void {
  pattern.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(text)) !== null) {
    const value = match[0];
    if (!accept(value)) continue;
    into.push({ type, start: match.index, end: match.index + value.length, value });
  }
}

function collectPerson(text: string, into: PiiEntity[]): void {
  PERSON_RE.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = PERSON_RE.exec(text)) !== null) {
    const name = match[1];
    if (!name) continue;
    const start = match.index + match[0].length - name.length;
    into.push({ type: "PERSON", start, end: start + name.length, value: name });
  }
}

function looksLikePhone(value: string): boolean {
  const digits = digitsOnly(value);
  return digits.length === 9 || (digits.length === 12 && digits.startsWith("351"));
}

function looksLikeIban(value: string): boolean {
  const compact = value.replace(/\s+/g, "").toUpperCase();
  if (compact.length < 15 || compact.length > 34) return false;
  // ISO 13616 checksum: move the first four chars to the end, A=10…Z=35, mod 97 == 1.
  const rearranged = compact.slice(4) + compact.slice(0, 4);
  let expanded = "";
  for (const char of rearranged) {
    const code = char.charCodeAt(0);
    expanded += code >= 65 && code <= 90 ? String(code - 55) : char;
  }
  return mod97(expanded) === 1;
}

function nifChecksum(value: string): boolean {
  if (!/^[1235689]\d{8}$/.test(value)) return false;
  let sum = 0;
  for (let i = 0; i < 8; i += 1) {
    sum += Number(value[i]) * (9 - i);
  }
  const remainder = sum % 11;
  const check = remainder < 2 ? 0 : 11 - remainder;
  return check === Number(value[8]);
}

function luhnOk(digits: string): boolean {
  if (digits.length < 13 || digits.length > 19) return false;
  let sum = 0;
  let alt = false;
  for (let i = digits.length - 1; i >= 0; i -= 1) {
    let n = Number(digits[i]);
    if (alt) {
      n *= 2;
      if (n > 9) n -= 9;
    }
    sum += n;
    alt = !alt;
  }
  return sum % 10 === 0;
}

function digitsOnly(value: string): string {
  return value.replace(/\D/g, "");
}

function mergeOverlaps(entities: PiiEntity[]): PiiEntity[] {
  const sorted = [...entities].sort((a, b) => a.start - b.start || b.end - a.end);
  const kept: PiiEntity[] = [];
  for (const entity of sorted) {
    const last = kept[kept.length - 1];
    if (last && entity.start < last.end) continue;
    kept.push(entity);
  }
  return kept;
}

function mod97(numeric: string): number {
  let remainder = 0;
  for (const char of numeric) {
    remainder = (remainder * 10 + Number(char)) % 97;
  }
  return remainder;
}
