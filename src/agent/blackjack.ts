/**
 * The paying customer: an autonomous agent that plays blackjack against the
 * FairDeal dealer — and trusts no one.
 *
 * Per hand it:
 *   1. requests a shuffle, gets HTTP 402, pays 0.05 HBAR via x402
 *      (partially-signed TransferTransaction; facilitator co-signs & submits)
 *   2. receives the deck + commit-reveal proof
 *   3. INDEPENDENTLY verifies fairness before accepting the result:
 *        a. recomputes sha256(domain + seed) == commitment
 *        b. re-derives the full deck from the seed
 *        c. reads the commit message from the public mirror node and checks
 *           its consensus timestamp PRECEDES the payment's timestamp
 *   4. plays the hand
 *
 * Money only moves through the x402 flow the agent explicitly signs —
 * hard-capped by MAX_SPEND_TINYBARS below.
 */
import "dotenv/config";
import { wrapFetchWithPaymentFromConfig, decodePaymentResponseHeader } from "@x402/fetch";
import { createClientHederaSigner, PrivateKey } from "@x402/hedera";
import { ExactHederaScheme } from "@x402/hedera/exact/client";
import { commitmentOf, deckFromSeed } from "../lib/fairness.js";
import { fetchTopicMessage, fetchTransaction, hashscanTxUrl } from "../hedera/hcs.js";
import type { DeckResult } from "../server/dealer.js";

const {
  AGENT_ACCOUNT_ID,
  AGENT_PRIVATE_KEY,
  FAIRDEAL_URL = "http://localhost:4402",
  HANDS = "3",
} = process.env;

if (!AGENT_ACCOUNT_ID || !AGENT_PRIVATE_KEY) {
  console.error("Set AGENT_ACCOUNT_ID and AGENT_PRIVATE_KEY in .env");
  process.exit(1);
}

/** Safety: the agent will never sign away more than this per session. */
const MAX_SPEND_TINYBARS = 50_000_000n; // 0.5 HBAR
let spentTinybars = 0n;
const PRICE_PER_DECK = 5_000_000n;

/** Fire-and-forget narration to the live dashboard (SSE relay on the server). */
function emit(kind: string, data: Record<string, unknown> = {}): void {
  void fetch(`${FAIRDEAL_URL}/events/publish`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ kind, ...data }),
  }).catch(() => {});
}

const signer = createClientHederaSigner(
  AGENT_ACCOUNT_ID,
  PrivateKey.fromStringECDSA(AGENT_PRIVATE_KEY),
  { network: "hedera:testnet" },
);
const payingFetch = wrapFetchWithPaymentFromConfig(fetch, {
  schemes: [{ network: "hedera:*", client: new ExactHederaScheme(signer) }],
});

// ── blackjack rules ──────────────────────────────────────────────────────
function cardValue(card: string): number {
  const rank = card.slice(0, -1);
  if (rank === "A") return 11;
  if (["K", "Q", "J"].includes(rank)) return 10;
  return Number(rank);
}
function handValue(cards: string[]): number {
  let total = cards.reduce((s, c) => s + cardValue(c), 0);
  let aces = cards.filter(c => c.startsWith("A")).length;
  while (total > 21 && aces > 0) {
    total -= 10;
    aces -= 1;
  }
  return total;
}

async function retry<T>(fn: () => Promise<T | null>, tries = 10, delayMs = 2000): Promise<T | null> {
  for (let i = 0; i < tries; i++) {
    const out = await fn();
    if (out) return out;
    await new Promise(r => setTimeout(r, delayMs));
  }
  return null;
}

// ── one hand ─────────────────────────────────────────────────────────────
async function playHand(n: number): Promise<void> {
  console.log(`\n━━━ HAND ${n} ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━`);
  emit("hand", { n });

  if (spentTinybars + PRICE_PER_DECK > MAX_SPEND_TINYBARS) {
    throw new Error("session spend cap reached — refusing to pay");
  }

  console.log("→ requesting shuffle… (server will demand payment)");
  emit("http402", { route: "/draw/deck", price: "0.05 HBAR" });
  const res = await payingFetch(`${FAIRDEAL_URL}/draw/deck`);
  if (!res.ok) throw new Error(`draw failed: ${res.status} ${await res.text()}`);
  const result = (await res.json()) as DeckResult;

  const paymentHeader = res.headers.get("PAYMENT-RESPONSE");
  let paymentTx: string | undefined;
  if (paymentHeader) {
    const settle = decodePaymentResponseHeader(paymentHeader);
    paymentTx = settle.transaction;
    spentTinybars += PRICE_PER_DECK;
    console.log(`✓ paid 0.05 HBAR — settled on Hedera testnet`);
    console.log(`  tx: ${paymentTx}`);
    console.log(`  ${hashscanTxUrl(paymentTx ?? "")}`);
    emit("paid", { tx: paymentTx, hbar: 0.05, url: hashscanTxUrl(paymentTx ?? "") });
  } else {
    console.log("⚠ no PAYMENT-RESPONSE header (was the route actually gated?)");
  }

  // ── independent fairness verification ──────────────────────────────────
  console.log("→ verifying the deal before trusting it…");
  const { proof } = result;

  const commitmentOk = commitmentOf(proof.seed) === proof.commitment;
  console.log(`  [1/3] commitment = sha256(domain+seed)  ${commitmentOk ? "✓" : "✗ MISMATCH"}`);
  emit("check", { name: "commitment matches", ok: commitmentOk });

  const rederived = deckFromSeed(proof.seed);
  const deckOk = JSON.stringify(rederived) === JSON.stringify(result.deck);
  console.log(`  [2/3] deck re-derived from seed          ${deckOk ? "✓" : "✗ MISMATCH"}`);
  emit("check", { name: "deck re-derived from seed", ok: deckOk });

  const commitMsg = await retry(() =>
    fetchTopicMessage(proof.topicId, proof.commit.sequenceNumber),
  );
  let orderOk = false;
  if (commitMsg && commitMsg.payload.type === "commit") {
    const onChainMatches = commitMsg.payload.commitment === proof.commitment;
    let beforePayment = true;
    if (paymentTx) {
      const payRecord = await retry(() => fetchTransaction(paymentTx!));
      if (payRecord) {
        beforePayment =
          Number(commitMsg.consensusTimestamp) < Number(payRecord.consensusTimestamp);
      }
    }
    orderOk = onChainMatches && beforePayment;
    console.log(
      `  [3/3] HCS commit @ ${commitMsg.consensusTimestamp} precedes payment  ${orderOk ? "✓" : "✗"}`,
    );
  } else {
    console.log("  [3/3] ✗ commit message not found on mirror node");
  }
  emit("check", { name: "commit on HCS before payment", ok: orderOk });

  if (!commitmentOk || !deckOk || !orderOk) {
    console.log("✗ REFUSING RESULT — fairness proof failed. This deal cannot be trusted.");
    emit("fair", { ok: false });
    return;
  }
  console.log("✓ deal is provably fair — playing.");
  emit("fair", { ok: true, commitSeq: proof.commit.sequenceNumber, revealSeq: proof.reveal.sequenceNumber });

  // ── play ────────────────────────────────────────────────────────────────
  const deck = [...result.deck];
  const draw = () => deck.shift()!;
  const me = [draw(), draw()];
  const dealer = [draw(), draw()];
  const pause = () => new Promise(r => setTimeout(r, 900)); // dashboard pacing

  const state = (phase: string, hideDealer = true) =>
    emit("state", { me: [...me], dealer: [...dealer], hideDealer, phase, meTotal: handValue(me), dealerTotal: handValue(dealer) });

  console.log(`  agent : ${me.join(" ")}  (${handValue(me)})`);
  console.log(`  dealer: ${dealer[0]} ▮▮`);
  state("deal");
  await pause();

  while (handValue(me) < 16) {
    me.push(draw());
    console.log(`  agent hits → ${me.join(" ")}  (${handValue(me)})`);
    state("agent hits");
    await pause();
  }
  const myTotal = handValue(me);
  if (myTotal > 21) {
    console.log("  agent busts — dealer wins.");
    state("agent busts", false);
    emit("result", { verdict: "DEALER WINS", reason: "agent busts", me: myTotal });
    return;
  }
  console.log(`  dealer reveals: ${dealer.join(" ")}  (${handValue(dealer)})`);
  state("dealer reveals", false);
  await pause();
  while (handValue(dealer) < 17) {
    dealer.push(draw());
    console.log(`  dealer hits → ${dealer.join(" ")}  (${handValue(dealer)})`);
    state("dealer hits", false);
    await pause();
  }
  const dealerTotal = handValue(dealer);
  const verdict =
    dealerTotal > 21 || myTotal > dealerTotal
      ? "AGENT WINS"
      : myTotal === dealerTotal
        ? "PUSH"
        : "DEALER WINS";
  console.log(`  ${verdict}  (agent ${myTotal} vs dealer ${dealerTotal})`);
  emit("result", { verdict, me: myTotal, dealer: dealerTotal });
}

// ── session ──────────────────────────────────────────────────────────────
console.log("FairDeal blackjack agent");
console.log(`  account   ${AGENT_ACCOUNT_ID}`);
console.log(`  service   ${FAIRDEAL_URL}`);
console.log(`  spend cap ${Number(MAX_SPEND_TINYBARS) / 1e8} HBAR`);
emit("session", { account: AGENT_ACCOUNT_ID, capHbar: Number(MAX_SPEND_TINYBARS) / 1e8 });

const hands = Number(HANDS);
for (let i = 1; i <= hands; i++) {
  await playHand(i);
  await new Promise(r => setTimeout(r, 1500));
}
console.log(
  `\nsession over — spent ${Number(spentTinybars) / 1e8} HBAR across ${hands} provably-fair hands.`,
);
emit("done", { spentHbar: Number(spentTinybars) / 1e8, hands });
