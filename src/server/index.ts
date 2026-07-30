/**
 * FairDeal resource server.
 *
 * Sells provably-fair randomness per draw over x402:
 *   GET /catalog        free   — prices + how it works
 *   GET /draw/deck      PAID   — 52-card shuffle + commit-reveal proof
 *   GET /draw/dice      PAID   — dice rolls + proof
 *   GET /verify/:topic/:seq  free — server-side convenience verifier
 *
 * Payments settle as real HBAR transfers on Hedera testnet via the x402
 * exact scheme; the Blocky402 facilitator co-signs and pays network fees.
 * The server itself holds keys ONLY for HCS anchoring — payment funds go
 * straight to PAY_TO, never through this process.
 */
import "dotenv/config";
import path from "node:path";
import { fileURLToPath } from "node:url";
import express from "express";
import { paymentMiddleware, x402ResourceServer } from "@x402/express";
import { HTTPFacilitatorClient } from "@x402/core/server";
import { ExactHederaScheme } from "@x402/hedera/exact/server";
import { Dealer } from "./dealer.js";
import { broadcast, publishHandler, sseHandler } from "./events.js";
import { makeHederaClient, fetchTopicMessage } from "../hedera/hcs.js";
import { commitmentOf } from "../lib/fairness.js";

const {
  FAIRDEAL_OPERATOR_ID,
  FAIRDEAL_OPERATOR_KEY,
  FAIRDEAL_TOPIC_ID,
  FAIRDEAL_PAYTO,
  FACILITATOR_URL = "https://api.testnet.blocky402.com",
  PORT = "4402",
  PRICE_DECK_TINYBARS = "5000000", // 0.05 HBAR
  PRICE_DICE_TINYBARS = "1000000", // 0.01 HBAR
} = process.env;

if (!FAIRDEAL_OPERATOR_ID || !FAIRDEAL_OPERATOR_KEY || !FAIRDEAL_TOPIC_ID) {
  console.error(
    "Missing env. Need FAIRDEAL_OPERATOR_ID, FAIRDEAL_OPERATOR_KEY, FAIRDEAL_TOPIC_ID " +
      "(run `pnpm setup:topic` once to create the topic).",
  );
  process.exit(1);
}
const payTo = FAIRDEAL_PAYTO ?? FAIRDEAL_OPERATOR_ID;

const hedera = makeHederaClient(FAIRDEAL_OPERATOR_ID, FAIRDEAL_OPERATOR_KEY);
const dealer = new Dealer(hedera, FAIRDEAL_TOPIC_ID, 4, broadcast);

const facilitator = new HTTPFacilitatorClient({ url: FACILITATOR_URL });
const resourceServer = new x402ResourceServer(facilitator).register(
  "hedera:*",
  new ExactHederaScheme(),
);

const app = express();

// ── live dashboard (free): static page + SSE feed ────────────────────────
const publicDir = path.join(path.dirname(fileURLToPath(import.meta.url)), "../../public");
app.use(express.static(publicDir));
app.get("/events", sseHandler);
app.post("/events/publish", express.json(), publishHandler);

app.use(
  paymentMiddleware(
    {
      "GET /draw/deck": {
        accepts: {
          scheme: "exact",
          network: "hedera:testnet",
          payTo,
          price: { amount: PRICE_DECK_TINYBARS, asset: "0.0.0" },
          maxTimeoutSeconds: 120,
        },
        description:
          "One provably-fair 52-card shuffle. Commitment anchored to HCS before payment; seed revealed after.",
      },
      "GET /draw/dice": {
        accepts: {
          scheme: "exact",
          network: "hedera:testnet",
          payTo,
          price: { amount: PRICE_DICE_TINYBARS, asset: "0.0.0" },
          maxTimeoutSeconds: 120,
        },
        description: "Provably-fair dice rolls (?count=&sides=), commit-reveal anchored on HCS.",
      },
      "GET /random/int": {
        accepts: {
          scheme: "exact",
          network: "hedera:testnet",
          payTo,
          price: { amount: PRICE_DICE_TINYBARS, asset: "0.0.0" },
          maxTimeoutSeconds: 120,
        },
        description: "Provably-fair uniform integers (?min=&max=&count=), commit-reveal on HCS.",
      },
      "GET /random/bytes": {
        accepts: {
          scheme: "exact",
          network: "hedera:testnet",
          payTo,
          price: { amount: PRICE_DICE_TINYBARS, asset: "0.0.0" },
          maxTimeoutSeconds: 120,
        },
        description: "Provably-fair random bytes (?n=), commit-reveal anchored on HCS.",
      },
      "GET /random/coinflip": {
        accepts: {
          scheme: "exact",
          network: "hedera:testnet",
          payTo,
          price: { amount: PRICE_DICE_TINYBARS, asset: "0.0.0" },
          maxTimeoutSeconds: 120,
        },
        description: "Provably-fair coin flip, commit-reveal anchored on HCS.",
      },
    },
    resourceServer,
  ),
);

app.get("/catalog", (_req, res) => {
  res.json({
    service: "FairDeal — provably-fair randomness, sold per draw",
    network: "hedera:testnet",
    payment: "x402 exact scheme, HBAR (asset 0.0.0)",
    facilitator: FACILITATOR_URL,
    hcsTopic: FAIRDEAL_TOPIC_ID,
    hashscan: `https://hashscan.io/testnet/topic/${FAIRDEAL_TOPIC_ID}`,
    products: [
      {
        route: "GET /draw/deck",
        price: `${Number(PRICE_DECK_TINYBARS) / 1e8} HBAR`,
        returns: "52-card shuffle + commit-reveal proof",
      },
      {
        route: "GET /draw/dice?count=2&sides=6",
        price: `${Number(PRICE_DICE_TINYBARS) / 1e8} HBAR`,
        returns: "dice rolls + commit-reveal proof",
      },
      {
        route: "GET /random/int?min=0&max=100&count=1",
        price: `${Number(PRICE_DICE_TINYBARS) / 1e8} HBAR`,
        returns: "uniform integers + proof",
      },
      {
        route: "GET /random/bytes?n=32",
        price: `${Number(PRICE_DICE_TINYBARS) / 1e8} HBAR`,
        returns: "hex bytes + proof",
      },
      {
        route: "GET /random/coinflip",
        price: `${Number(PRICE_DICE_TINYBARS) / 1e8} HBAR`,
        returns: "heads|tails + proof",
      },
    ],
    trustModel:
      "Every draw's commitment hash is timestamped on Hedera Consensus Service BEFORE payment is accepted. " +
      "After payment the seed is revealed on the same topic. Verify independently via the mirror node.",
    committedShufflesReady: dealer.available(),
  });
});

app.get("/draw/deck", async (_req, res) => {
  try {
    const result = await dealer.drawDeck();
    broadcast("sold", { product: "deck", hbar: Number(PRICE_DECK_TINYBARS) / 1e8 });
    res.json(result);
  } catch (err) {
    res.status(503).json({ error: String(err) });
  }
});

app.get("/draw/dice", async (req, res) => {
  const count = Math.min(Math.max(Number(req.query.count ?? 2), 1), 32);
  const sides = Math.min(Math.max(Number(req.query.sides ?? 6), 2), 1000);
  try {
    const result = await dealer.drawDice(count, sides);
    broadcast("sold", { product: "dice", hbar: Number(PRICE_DICE_TINYBARS) / 1e8 });
    res.json(result);
  } catch (err) {
    res.status(503).json({ error: String(err) });
  }
});

app.get("/random/int", async (req, res) => {
  const count = Math.min(Math.max(Number(req.query.count ?? 1), 1), 128);
  const min = Number(req.query.min ?? 0);
  const max = Number(req.query.max ?? 100);
  if (!Number.isSafeInteger(min) || !Number.isSafeInteger(max) || max < min || max - min >= 2 ** 32) {
    res.status(400).json({ error: "need integers min <= max with range < 2^32" });
    return;
  }
  try {
    const result = await dealer.drawInts(count, min, max);
    broadcast("sold", { product: "int", hbar: Number(PRICE_DICE_TINYBARS) / 1e8 });
    res.json(result);
  } catch (err) {
    res.status(503).json({ error: String(err) });
  }
});

app.get("/random/bytes", async (req, res) => {
  const n = Math.min(Math.max(Number(req.query.n ?? 32), 1), 1024);
  try {
    const result = await dealer.drawBytes(n);
    broadcast("sold", { product: "bytes", hbar: Number(PRICE_DICE_TINYBARS) / 1e8 });
    res.json(result);
  } catch (err) {
    res.status(503).json({ error: String(err) });
  }
});

app.get("/random/coinflip", async (_req, res) => {
  try {
    const result = await dealer.drawCoinflip();
    broadcast("sold", { product: "coinflip", hbar: Number(PRICE_DICE_TINYBARS) / 1e8 });
    res.json(result);
  } catch (err) {
    res.status(503).json({ error: String(err) });
  }
});

/** Free convenience verifier — the real check needs no server at all. */
app.get("/verify/:seq", async (req, res) => {
  const seq = Number(req.params.seq);
  const msg = await fetchTopicMessage(FAIRDEAL_TOPIC_ID, seq);
  if (!msg) {
    res.status(404).json({ error: "message not found on mirror node (ingest lags a few seconds)" });
    return;
  }
  const { payload, consensusTimestamp } = msg;
  if (payload.type === "reveal") {
    res.json({
      sequence: seq,
      consensusTimestamp,
      payload,
      recomputedCommitment: commitmentOf(payload.seed),
      note: "Find the matching commit message (same id, earlier seq) and compare commitments + timestamps.",
    });
  } else {
    res.json({ sequence: seq, consensusTimestamp, payload });
  }
});

const port = Number(PORT);
console.log("[fairdeal] warming commitment pool (anchoring to HCS)…");
await dealer.warmUp();
app.listen(port, () => {
  console.log(`[fairdeal] listening on http://localhost:${port}`);
  console.log(`[fairdeal] topic https://hashscan.io/testnet/topic/${FAIRDEAL_TOPIC_ID}`);
  console.log(`[fairdeal] payTo ${payTo} · facilitator ${FACILITATOR_URL}`);
});
