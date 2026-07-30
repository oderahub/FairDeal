/**
 * Standalone third-party auditor. Needs NO keys and NO trust in the server —
 * only the public mirror node.
 *
 * Usage: pnpm verify <topicId> <commitSeq> <revealSeq>
 *
 * Checks:
 *   1. commit and reveal messages exist on the topic and share the same id
 *   2. sha256(domain + revealed seed) equals the committed hash
 *   3. commit consensus timestamp strictly precedes reveal
 *   4. re-derives the deck from the seed and prints it
 */
import {
  bytesFromSeed,
  coinflipFromSeed,
  commitmentOf,
  deckFromSeed,
  deckHash,
  diceFromSeed,
  intsFromSeed,
} from "../lib/fairness.js";
import { fetchTopicMessage } from "../hedera/hcs.js";

/** Re-derive any product from seed + the parameters recorded in the reveal. */
function rederive(seed: string, product?: { kind: string; [k: string]: unknown }): string[] {
  switch (product?.kind) {
    case "dice":
      return diceFromSeed(seed, Number(product.count), Number(product.sides)).map(String);
    case "int":
      return intsFromSeed(seed, Number(product.count), Number(product.min), Number(product.max)).map(String);
    case "bytes":
      return [bytesFromSeed(seed, Number(product.n))];
    case "coinflip":
      return [coinflipFromSeed(seed)];
    default:
      return deckFromSeed(seed); // "deck" and legacy reveals without product info
  }
}

const [topicId, commitSeqArg, revealSeqArg] = process.argv.slice(2);
if (!topicId || !commitSeqArg || !revealSeqArg) {
  console.error("usage: pnpm verify <topicId> <commitSeq> <revealSeq>");
  process.exit(1);
}

const commit = await fetchTopicMessage(topicId, Number(commitSeqArg));
const reveal = await fetchTopicMessage(topicId, Number(revealSeqArg));
if (!commit || commit.payload.type !== "commit") {
  console.error(`no commit message at seq ${commitSeqArg}`);
  process.exit(1);
}
if (!reveal || reveal.payload.type !== "reveal") {
  console.error(`no reveal message at seq ${revealSeqArg}`);
  process.exit(1);
}

const sameId = commit.payload.id === reveal.payload.id;
const hashOk = commitmentOf(reveal.payload.seed) === commit.payload.commitment;
const orderOk = Number(commit.consensusTimestamp) < Number(reveal.consensusTimestamp);
const deck = rederive(reveal.payload.seed, reveal.payload.product);
const deckOk = deckHash(deck) === reveal.payload.deckHash;

console.log(`topic          ${topicId}`);
console.log(`draw id        ${commit.payload.id}`);
console.log(`ids match      ${sameId ? "✓" : "✗"}`);
console.log(`commitment     ${hashOk ? "✓ sha256(domain+seed) matches" : "✗ MISMATCH"}`);
console.log(`ordering       ${orderOk ? "✓" : "✗"} commit ${commit.consensusTimestamp} < reveal ${reveal.consensusTimestamp}`);
console.log(`product        ${reveal.payload.product?.kind ?? "deck"}`);
console.log(`payload hash   ${deckOk ? "✓" : "✗"}`);
console.log(`payload        ${deck.slice(0, 10).join(" ")}${deck.length > 10 ? " …" : ""}`);
console.log(
  sameId && hashOk && orderOk && deckOk
    ? "\nVERDICT: provably fair ✓"
    : "\nVERDICT: FAILED ✗",
);
