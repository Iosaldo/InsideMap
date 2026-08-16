import { randomBytes } from "node:crypto";

import { Injectable } from "@nestjs/common";

import type { Clock, IdGenerator } from "../ports";

@Injectable()
export class SystemClock implements Clock {
  now(): number {
    return Date.now();
  }
}

/**
 * Lexicographically sortable identifiers.
 *
 * A 48-bit millisecond timestamp followed by 80 bits of randomness, base32
 * encoded — the ULID layout. Sortability matters here: these ids are primary
 * keys on a table that is written in time order and read in time order, and a
 * random UUID scatters inserts across the index, fragmenting it under exactly
 * the append-heavy load this table is designed for.
 */
@Injectable()
export class UlidGenerator implements IdGenerator {
  /** Crockford base32 — no I, L, O or U, so ids survive being read aloud. */
  private static readonly ALPHABET = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";

  generate(prefix: string): string {
    return `${prefix}_${this.timePart(Date.now())}${this.randomPart()}`;
  }

  private timePart(timestamp: number): string {
    let remaining = timestamp;
    let encoded = "";
    for (let i = 0; i < 10; i += 1) {
      encoded = UlidGenerator.ALPHABET[remaining % 32] + encoded;
      remaining = Math.floor(remaining / 32);
    }
    return encoded;
  }

  private randomPart(): string {
    const bytes = randomBytes(16);
    let encoded = "";
    for (let i = 0; i < 16; i += 1) {
      // `!` is safe: the loop is bounded by the buffer length.
      encoded += UlidGenerator.ALPHABET[bytes[i]! % 32];
    }
    return encoded;
  }
}
