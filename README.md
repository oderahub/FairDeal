# FairDeal 🎴

**Trust-as-a-Service for autonomous agents — verifiable randomness, sold per draw over x402, settled on Hedera.**

AI agents can already pay for APIs with x402. But what happens when they need something
they can't simply *trust* — like randomness? Machine-to-machine commerce has no referee. When two agents need a fair coin flip, a lottery
draw, an unbiased sample, or a shuffled deck — and neither trusts the other — there is no
court to appeal to. The cryptographic fix (commit-reveal) has existed for years, but it's
always been sold like enterprise software: SDKs, subscriptions, oracle contracts (Chainlink
VRF and friends). If you need **one** fair draw, there's no counter to buy it at.

FairDeal is that counter. It's an HTTP endpoint:

1. `GET /draw/deck` → **`402 Payment Required`** — 0.05 HBAR
2. Your agent signs an HBAR transfer (x402 exact scheme); a facilitator co-signs, pays the network fee, and settles it on Hedera
3. You get a 52-card shuffle **plus a proof**: the shuffle's commitment hash was anchored to
   Hedera Consensus Service *before you paid*, and the seed is revealed *after*
4. Anyone, forever, can verify on the public mirror node that the deal was fair

No account. No API key. No subscription. No trust. **Fairness as a commodity.**

Think Chainlink-VRF-shaped value, but consumable as a plain HTTP call by anything that can
pay — which, thanks to x402, now includes autonomous agents.

**Blackjack is just the demo.** The primitive underneath is general: one commit-reveal engine,
HCS-anchored, selling any shape of verifiable randomness per call —

| you need | endpoint | who buys it |
|---|---|---|
| a fair shuffle | `/draw/deck` | games, tournaments |
| dice / uniform ints | `/draw/dice`, `/random/int` | lotteries, NFT mint ordering, raffles |
| unbiased bytes | `/random/bytes` | sampling, simulations, nonces, benchmarks |
| a coin flip | `/random/coinflip` | leader election, A/B splits, dispute resolution between agents |

```bash
pnpm buy /random/coinflip
# paid → 0.0.7162784@1785372344.692956578
# { "kind": "coinflip", "value": "heads", "proof": { …HCS commit seq 19, reveal seq 24… } }
```

## Live artifacts (Hedera testnet)

| What | Where |
|---|---|
| HCS fairness anchor (commits + reveals) | [topic 0.0.9835210](https://hashscan.io/testnet/topic/0.0.9835210) |
| x402 payment, hand 1 | [0.0.7162784@1785370102.236031415](https://hashscan.io/testnet/transaction/0.0.7162784@1785370102.236031415) |
| x402 payment, hand 2 | [0.0.7162784@1785370105.837095031](https://hashscan.io/testnet/transaction/0.0.7162784@1785370105.837095031) |
| x402 payment, hand 3 | [0.0.7162784@1785370114.150315795](https://hashscan.io/testnet/transaction/0.0.7162784@1785370114.150315795) |
| x402 payment, coinflip (0.01 HBAR) | [0.0.7162784@1785372344.692956578](https://hashscan.io/testnet/transaction/0.0.7162784@1785372344.692956578) |
| x402 payment, random int (0.01 HBAR) | [0.0.7162784@1785372360.254508856](https://hashscan.io/testnet/transaction/0.0.7162784@1785372360.254508856) |

In each payment: the **agent** (`0.0.6866966`) pays the product price (0.05 HBAR per shuffle,
0.01 per draw), the **service** (`0.0.6914839`) receives it in full, and the **facilitator**
(`0.0.7162784`, Blocky402) is the fee payer that co-signed and submitted — the x402 `exact`
scheme for Hedera, working as specified.

## How the trust model works

```
        BEFORE payment                        AFTER payment
┌─────────────────────────────┐    ┌────────────────────────────────┐
│ server picks 256-bit seed   │    │ server reveals seed on HCS     │
│ commitment = sha256(        │    │ buyer re-derives deck from     │
│   "fairdeal:v1:" + seed)    │    │   seed (SHA-256 DRBG +         │
│ commitment → HCS topic      │    │   Fisher-Yates)                │
│   (public, timestamped)     │    │ buyer checks:                  │
└─────────────────────────────┘    │  • sha256(domain+seed) ==      │
                                   │      on-chain commitment       │
     x402 payment happens          │  • commit consensus timestamp  │
     between these two steps       │      < payment timestamp       │
                                   └────────────────────────────────┘
```

The server **cannot cheat**: the outcome was fixed (and publicly timestamped) before it knew
who was paying. The worst it can do is refuse to reveal — which the buyer detects immediately
and stops paying. The buyer **cannot dispute**: the proof is on a public ledger.

Randomness expansion is a deliberately boring SHA-256 counter DRBG with rejection sampling
([src/lib/fairness.ts](src/lib/fairness.ts)) so anyone can re-derive a deck from a seed in a
few lines of any language.

## Why Hedera — every rail is load-bearing

- **Fixed $0.0001 HBAR transfer fee** → selling randomness at $0.002/draw is *profitable*.
  On chains with variable gas, the fee eats the product. This is the business model, not a footnote.
- **HCS** → the commitment's consensus timestamp *is* the trust guarantee. Ordered, immutable,
  cheap, purpose-built for exactly this.
- **Mirror nodes** → third-party verification requires zero keys and zero SDKs — just two REST calls.
- **x402 facilitator fee-payer model** → the paying agent needs no gas strategy; the merchant
  server holds no payment keys at all (its only key is for HCS anchoring).

## Architecture

```
┌──────────────┐   1. GET /draw/deck                ┌──────────────┐
│              │ ─────────────────────────────────→ │              │
│   agent      │   2. 402 + payment requirements    │  FairDeal    │
│  (customer)  │ ←───────────────────────────────── │   server     │
│              │   3. partially-signed HBAR         │              │
│ blackjack.ts │      TransferTransaction           │  express +   │
│              │ ─────────────────────────────────→ │  @x402/      │
│ @x402/fetch  │                                    │  express     │
│ @x402/hedera │          4. verify + settle        │              │
└──────┬───────┘   ┌──────────────┐ ←────────────── └──────┬───────┘
       │           │  Blocky402   │ ────────────────→      │
       │           │ facilitator  │  5. co-sign, pay fee,  │
       │           └──────┬───────┘     submit to Hedera   │
       │                  ▼                                ▼
       │           ┌────────────────────────────────────────────┐
       │  verify   │              HEDERA TESTNET                │
       └─────────→ │  HBAR transfer   ·   HCS topic 0.0.9835210 │
        (mirror    │  agent → payTo       commit + reveal msgs  │
         node,     └────────────────────────────────────────────┘
         no keys)
```

## Run it

```bash
pnpm install
cp .env.example .env   # fill in two funded testnet accounts (portal.hedera.com)
pnpm setup:topic       # once — prints FAIRDEAL_TOPIC_ID for .env
pnpm server            # anchors a commitment pool to HCS, listens on :4402
```

Then open **http://localhost:4402** — the live dashboard (blackjack table + payment/proof
ledger, streaming over SSE) — and in a second terminal:

```bash
HANDS=2 pnpm agent     # the customer: pays per hand, verifies, plays blackjack
pnpm buy /random/coinflip   # or buy any product directly
```

Audit any past draw with nothing but a topic id and two sequence numbers — the verifier
holds no keys and never contacts FairDeal, it reads only public mirror-node data:

```bash
pnpm verify 0.0.9835210 3 9
# VERDICT: provably fair ✓

pnpm verify 0.0.9835210 26 32   # deliberately mismatched commit/reveal pair
# VERDICT: FAILED ✗  — the verifier has teeth; wrong pairs fail immediately
```

Offline sanity tests: `npx tsx src/tools/selftest.ts` · Typecheck: `pnpm typecheck`

## Endpoints

| Route | Price | Returns |
|---|---|---|
| `GET /catalog` | free | prices, topic, trust model |
| `GET /draw/deck` | 0.05 HBAR | 52-card shuffle + proof bundle |
| `GET /draw/dice?count=2&sides=6` | 0.01 HBAR | dice rolls + proof bundle |
| `GET /random/int?min=&max=&count=` | 0.01 HBAR | uniform integers + proof bundle |
| `GET /random/bytes?n=32` | 0.01 HBAR | hex bytes + proof bundle |
| `GET /random/coinflip` | 0.01 HBAR | heads/tails + proof bundle |
| `GET /verify/:seq` | free | mirror-node lookup convenience |
| `GET /` | free | live dashboard (table + payment/proof ledger) |

Every paid route runs the same commit-reveal engine: commitment anchored to HCS pre-sale,
seed revealed post-delivery, independently verifiable forever. Each reveal also records the
**product parameters on-chain** (kind, range, count…), so a third party can re-derive any
payload — not just decks — from public data alone. `pnpm buy <path>` is a generic paying
client — the blackjack agent is just one showcase customer.

## The agent is paranoid by design

The demo customer ([src/agent/blackjack.ts](src/agent/blackjack.ts)) refuses any result unless:

1. `sha256(domain + seed)` equals the commitment it was sold
2. the deck re-derives byte-for-byte from the seed
3. the commit's HCS consensus timestamp **precedes the payment's** consensus timestamp
   (both read from the public mirror node)

It also enforces a hard session spend cap (0.5 HBAR) — it can never sign away more,
no matter what the server demands.

## Stack

`@x402/core` · `@x402/express` · `@x402/fetch` · `@x402/hedera` (exact scheme, v2) ·
[Blocky402](https://blocky402.com) testnet facilitator · `@hiero-ledger/sdk` for HCS ·
Express 5 · TypeScript, zero other runtime deps.

Built for the [Hedera x402 bounty](https://hedera.com/x402-bounty/), July 2026.
