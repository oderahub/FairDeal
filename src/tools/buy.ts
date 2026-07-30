/**
 * Generic paying client — buy any FairDeal product from the command line.
 *
 * Usage:
 *   pnpm buy /random/coinflip
 *   pnpm buy "/random/int?min=1&max=1000000"
 *   pnpm buy /random/bytes?n=16
 *   pnpm buy /draw/deck
 *
 * Demonstrates that ANY x402-capable client can consume the service —
 * the blackjack agent is just one showcase customer.
 */
import "dotenv/config";
import { wrapFetchWithPaymentFromConfig, decodePaymentResponseHeader } from "@x402/fetch";
import { createClientHederaSigner, PrivateKey } from "@x402/hedera";
import { ExactHederaScheme } from "@x402/hedera/exact/client";
import { hashscanTxUrl } from "../hedera/hcs.js";

const { AGENT_ACCOUNT_ID, AGENT_PRIVATE_KEY, FAIRDEAL_URL = "http://localhost:4402" } = process.env;
const path = process.argv[2];
if (!path || !AGENT_ACCOUNT_ID || !AGENT_PRIVATE_KEY) {
  console.error("usage: pnpm buy <path>   (needs AGENT_ACCOUNT_ID / AGENT_PRIVATE_KEY in .env)");
  process.exit(1);
}

const signer = createClientHederaSigner(
  AGENT_ACCOUNT_ID,
  PrivateKey.fromStringECDSA(AGENT_PRIVATE_KEY),
  { network: "hedera:testnet" },
);
const payingFetch = wrapFetchWithPaymentFromConfig(fetch, {
  schemes: [{ network: "hedera:*", client: new ExactHederaScheme(signer) }],
});

const res = await payingFetch(`${FAIRDEAL_URL}${path}`);
if (!res.ok) {
  console.error(`${res.status}: ${await res.text()}`);
  process.exit(1);
}
const header = res.headers.get("PAYMENT-RESPONSE");
if (header) {
  const settle = decodePaymentResponseHeader(header);
  console.log(`paid → ${settle.transaction}`);
  console.log(`       ${hashscanTxUrl(settle.transaction)}`);
}
console.log(JSON.stringify(await res.json(), null, 2));
