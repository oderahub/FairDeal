/**
 * The dealer: maintains a pool of pre-committed shuffles.
 *
 * Every shuffle's commitment is anchored to HCS *before* it can be sold —
 * that ordering is the entire trust model. When a paid request arrives we
 * pop a committed seed, reveal it on HCS, and hand the buyer the deck plus
 * everything needed to verify independently.
 */
import { randomUUID } from "node:crypto";
import type { Client } from "@hiero-ledger/sdk";
import {
  COMMIT_DOMAIN,
  bytesFromSeed,
  coinflipFromSeed,
  commitmentOf,
  deckFromSeed,
  deckHash,
  diceFromSeed,
  intsFromSeed,
  newSeed,
} from "../lib/fairness.js";
import {
  type HcsAnchor,
  hashscanTopicUrl,
  submitMessage,
} from "../hedera/hcs.js";

interface PendingCommit {
  id: string;
  seed: string;
  commitment: string;
  commit: HcsAnchor;
  committedAt: string;
}

export interface ProofBundle {
  id: string;
  seed: string;
  commitment: string;
  commitmentAlg: string;
  topicId: string;
  commit: HcsAnchor & { hashscan: string };
  reveal: HcsAnchor & { hashscan: string };
  howToVerify: string[];
}

export interface DeckResult {
  kind: "deck";
  deck: string[];
  deckHash: string;
  proof: ProofBundle;
}

export interface DiceResult {
  kind: "dice";
  rolls: number[];
  sides: number;
  proof: ProofBundle;
}

export interface RandomResult {
  kind: "int" | "bytes" | "coinflip";
  value: unknown;
  proof: ProofBundle;
}

export class Dealer {
  private pool: PendingCommit[] = [];
  private replenishing = false;

  constructor(
    private readonly client: Client,
    private readonly topicId: string,
    private readonly poolTarget = 4,
    /** Optional dashboard hook — fired on commit/reveal anchoring. */
    private readonly onEvent: (kind: string, data: Record<string, unknown>) => void = () => {},
  ) {}

  /** Anchor one fresh commitment to HCS. */
  private async commitOne(): Promise<PendingCommit> {
    const id = randomUUID();
    const seed = newSeed();
    const commitment = commitmentOf(seed);
    const commit = await submitMessage(this.client, this.topicId, {
      v: 1,
      type: "commit",
      id,
      commitment,
      alg: `sha256("${COMMIT_DOMAIN}" + seed)`,
    });
    const record: PendingCommit = {
      id,
      seed,
      commitment,
      commit,
      committedAt: new Date().toISOString(),
    };
    console.log(
      `[dealer] committed ${id.slice(0, 8)}… → HCS seq ${commit.sequenceNumber} (${commitment.slice(0, 16)}…)`,
    );
    this.onEvent("commit", {
      id,
      seq: commit.sequenceNumber,
      commitment: commitment.slice(0, 16),
    });
    return record;
  }

  async warmUp(): Promise<void> {
    while (this.pool.length < this.poolTarget) {
      this.pool.push(await this.commitOne());
    }
  }

  private replenish(): void {
    if (this.replenishing) return;
    this.replenishing = true;
    void (async () => {
      try {
        while (this.pool.length < this.poolTarget) {
          this.pool.push(await this.commitOne());
        }
      } catch (err) {
        console.error("[dealer] replenish failed:", err);
      } finally {
        this.replenishing = false;
      }
    })();
  }

  /** How many pre-committed shuffles are ready to sell. */
  available(): number {
    return this.pool.length;
  }

  /** Pop a committed seed, reveal it on HCS, return result + proof. */
  private async settle(
    product: { kind: string; [key: string]: unknown },
    buildResult: (seed: string) => { payloadHash: string },
  ): Promise<{ pending: PendingCommit; reveal: HcsAnchor }> {
    const pending = this.pool.shift();
    if (!pending) throw new Error("No pre-committed shuffles available; retry shortly");
    this.replenish();
    const reveal = await submitMessage(this.client, this.topicId, {
      v: 1,
      type: "reveal",
      id: pending.id,
      seed: pending.seed,
      deckHash: buildResult(pending.seed).payloadHash,
      product,
    });
    console.log(
      `[dealer] revealed  ${pending.id.slice(0, 8)}… → HCS seq ${reveal.sequenceNumber}`,
    );
    this.onEvent("reveal", {
      id: pending.id,
      commitSeq: pending.commit.sequenceNumber,
      revealSeq: reveal.sequenceNumber,
    });
    return { pending, reveal };
  }

  private proof(pending: PendingCommit, reveal: HcsAnchor): ProofBundle {
    return {
      id: pending.id,
      seed: pending.seed,
      commitment: pending.commitment,
      commitmentAlg: `sha256("${COMMIT_DOMAIN}" + seed)`,
      topicId: this.topicId,
      commit: { ...pending.commit, hashscan: hashscanTopicUrl(this.topicId) },
      reveal: { ...reveal, hashscan: hashscanTopicUrl(this.topicId) },
      howToVerify: [
        `1. recompute sha256("${COMMIT_DOMAIN}" + seed) and check it equals \`commitment\``,
        `2. fetch HCS message seq ${pending.commit.sequenceNumber} on topic ${this.topicId} from the mirror node; its \`commitment\` must match and its consensus timestamp must PRECEDE your payment`,
        `3. re-derive the deck/rolls from the seed (SHA-256 counter DRBG + Fisher-Yates, see repo) and check it matches what you were served`,
        `4. mirror node: https://testnet.mirrornode.hedera.com/api/v1/topics/${this.topicId}/messages/${pending.commit.sequenceNumber}`,
      ],
    };
  }

  async drawDeck(): Promise<DeckResult> {
    let deck: string[] = [];
    const { pending, reveal } = await this.settle({ kind: "deck" }, seed => {
      deck = deckFromSeed(seed);
      return { payloadHash: deckHash(deck) };
    });
    return { kind: "deck", deck, deckHash: deckHash(deck), proof: this.proof(pending, reveal) };
  }

  async drawDice(count: number, sides: number): Promise<DiceResult> {
    let rolls: number[] = [];
    const { pending, reveal } = await this.settle({ kind: "dice", count, sides }, seed => {
      rolls = diceFromSeed(seed, count, sides);
      return { payloadHash: deckHash(rolls.map(String)) };
    });
    return { kind: "dice", rolls, sides, proof: this.proof(pending, reveal) };
  }

  async drawInts(count: number, min: number, max: number): Promise<RandomResult> {
    let value: number[] = [];
    const { pending, reveal } = await this.settle({ kind: "int", count, min, max }, seed => {
      value = intsFromSeed(seed, count, min, max);
      return { payloadHash: deckHash(value.map(String)) };
    });
    return { kind: "int", value, proof: this.proof(pending, reveal) };
  }

  async drawBytes(n: number): Promise<RandomResult> {
    let value = "";
    const { pending, reveal } = await this.settle({ kind: "bytes", n }, seed => {
      value = bytesFromSeed(seed, n);
      return { payloadHash: deckHash([value]) };
    });
    return { kind: "bytes", value, proof: this.proof(pending, reveal) };
  }

  async drawCoinflip(): Promise<RandomResult> {
    let value: "heads" | "tails" = "heads";
    const { pending, reveal } = await this.settle({ kind: "coinflip" }, seed => {
      value = coinflipFromSeed(seed);
      return { payloadHash: deckHash([value]) };
    });
    return { kind: "coinflip", value, proof: this.proof(pending, reveal) };
  }
}
