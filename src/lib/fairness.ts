/**
 * FairDeal fairness core — deterministic, dependency-free, reproducible anywhere.
 *
 * Commit-reveal scheme:
 *   1. Server generates a 256-bit random seed.
 *   2. commitment = sha256("fairdeal:v1:" + seed) is anchored to Hedera
 *      Consensus Service BEFORE any payment is accepted.
 *   3. After the client pays (x402), the seed is revealed on HCS and the
 *      shuffle is delivered.
 *   4. Anyone can recompute the commitment from the seed and the deck from
 *      the seed, and check HCS consensus timestamps to prove the shuffle
 *      was fixed before payment. The server cannot cheat; the client cannot
 *      claim it did.
 *
 * Randomness expansion is a simple SHA-256 counter DRBG with rejection
 * sampling, so any independent party can re-derive the deck from the seed
 * in a few lines of code in any language.
 */
import { createHash, randomBytes } from "node:crypto";

export const COMMIT_DOMAIN = "fairdeal:v1:";

export function sha256Hex(input: string): string {
  return createHash("sha256").update(input, "utf8").digest("hex");
}

/** 256-bit hex seed. */
export function newSeed(): string {
  return randomBytes(32).toString("hex");
}

/** Commitment published to HCS before payment. */
export function commitmentOf(seed: string): string {
  return sha256Hex(COMMIT_DOMAIN + seed);
}

/**
 * SHA-256 counter DRBG. Yields uniform integers in [0, max) via rejection
 * sampling over 4-byte big-endian chunks.
 */
export class SeededRng {
  private counter = 0;
  private buffer: Buffer = Buffer.alloc(0);
  private offset = 0;

  constructor(private readonly seed: string) {}

  private refill(): void {
    this.buffer = createHash("sha256")
      .update(`${this.seed}:${this.counter}`, "utf8")
      .digest();
    this.counter += 1;
    this.offset = 0;
  }

  private nextUint32(): number {
    if (this.offset + 4 > this.buffer.length) this.refill();
    const value = this.buffer.readUInt32BE(this.offset);
    this.offset += 4;
    return value;
  }

  /** Uniform integer in [0, max), max <= 2^32. */
  nextInt(max: number): number {
    if (max <= 0 || max > 0x1_0000_0000) throw new Error(`bad max: ${max}`);
    const limit = Math.floor(0x1_0000_0000 / max) * max; // rejection threshold
    let v = this.nextUint32();
    while (v >= limit) v = this.nextUint32();
    return v % max;
  }
}

/** Deterministic Fisher-Yates permutation of [0..n) from a seed. */
export function permutation(n: number, seed: string): number[] {
  const rng = new SeededRng(seed);
  const arr = Array.from({ length: n }, (_, i) => i);
  for (let i = n - 1; i > 0; i--) {
    const j = rng.nextInt(i + 1);
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  return arr;
}

const SUITS = ["♠", "♥", "♦", "♣"] as const;
const RANKS = ["A", "2", "3", "4", "5", "6", "7", "8", "9", "10", "J", "Q", "K"] as const;

/** Card index 0..51 → human card. Index = suit * 13 + rank. */
export function cardName(index: number): string {
  return `${RANKS[index % 13]}${SUITS[Math.floor(index / 13)]}`;
}

/** Full 52-card deck order derived from a seed. */
export function deckFromSeed(seed: string): string[] {
  return permutation(52, seed).map(cardName);
}

/** Deterministic dice rolls from a seed. */
export function diceFromSeed(seed: string, count: number, sides: number): number[] {
  const rng = new SeededRng(seed);
  return Array.from({ length: count }, () => rng.nextInt(sides) + 1);
}

/** Deterministic uniform integers in [min, max] from a seed. */
export function intsFromSeed(seed: string, count: number, min: number, max: number): number[] {
  if (max < min) throw new Error("max < min");
  const rng = new SeededRng(seed);
  return Array.from({ length: count }, () => min + rng.nextInt(max - min + 1));
}

/** Deterministic bytes (hex) from a seed. */
export function bytesFromSeed(seed: string, n: number): string {
  const rng = new SeededRng(seed);
  let out = "";
  for (let i = 0; i < n; i++) out += rng.nextInt(256).toString(16).padStart(2, "0");
  return out;
}

/** Deterministic coin flip from a seed. */
export function coinflipFromSeed(seed: string): "heads" | "tails" {
  return new SeededRng(seed).nextInt(2) === 0 ? "heads" : "tails";
}

/** Hash of a delivered deck, included in the HCS reveal message. */
export function deckHash(deck: string[]): string {
  return sha256Hex(deck.join(","));
}
