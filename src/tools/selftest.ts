/** Offline self-test of the fairness core. Run: npx tsx src/tools/selftest.ts */
import { deckFromSeed, commitmentOf, diceFromSeed, deckHash } from "../lib/fairness.js";

const seed = "a".repeat(64);
const d1 = deckFromSeed(seed);
const d2 = deckFromSeed(seed);
const checks: [string, boolean][] = [
  ["deterministic", JSON.stringify(d1) === JSON.stringify(d2)],
  ["52 unique cards", new Set(d1).size === 52],
  ["different seed differs", JSON.stringify(d1) !== JSON.stringify(deckFromSeed("b".repeat(64)))],
  ["commitment stable", commitmentOf(seed) === commitmentOf(seed)],
  ["dice in range", diceFromSeed(seed, 100, 6).every(r => r >= 1 && r <= 6)],
  ["deck hash stable", deckHash(d1) === deckHash(d2)],
];
console.log("deck head:", d1.slice(0, 8).join(" "));
console.log("dice:", diceFromSeed(seed, 5, 6).join(","));
let failed = 0;
for (const [name, ok] of checks) {
  console.log(`${ok ? "✓" : "✗"} ${name}`);
  if (!ok) failed++;
}
process.exit(failed ? 1 : 0);
