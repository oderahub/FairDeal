/** One-time setup: create the FairDeal HCS topic. Prints the topic id. */
import "dotenv/config";
import { createTopic, makeHederaClient, hashscanTopicUrl } from "../hedera/hcs.js";

const { FAIRDEAL_OPERATOR_ID, FAIRDEAL_OPERATOR_KEY } = process.env;
if (!FAIRDEAL_OPERATOR_ID || !FAIRDEAL_OPERATOR_KEY) {
  console.error("Set FAIRDEAL_OPERATOR_ID and FAIRDEAL_OPERATOR_KEY in .env first.");
  process.exit(1);
}

const client = makeHederaClient(FAIRDEAL_OPERATOR_ID, FAIRDEAL_OPERATOR_KEY);
const topicId = await createTopic(client, "FairDeal commit-reveal fairness anchor (x402 bounty)");
console.log(`FAIRDEAL_TOPIC_ID=${topicId}`);
console.log(hashscanTopicUrl(topicId));
client.close();
