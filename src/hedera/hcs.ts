/**
 * Hedera Consensus Service anchoring + mirror-node verification.
 *
 * The server's only on-chain writes are HCS topic messages (commit before
 * payment, reveal after delivery). Verification is done read-only against
 * the public mirror node, so any third party can audit without keys.
 */
import {
  AccountId,
  Client,
  PrivateKey,
  TopicCreateTransaction,
  TopicMessageSubmitTransaction,
} from "@hiero-ledger/sdk";

const MIRROR_BASE = "https://testnet.mirrornode.hedera.com/api/v1";

export interface HcsAnchor {
  topicId: string;
  sequenceNumber: number;
  /** Filled in later by mirror-node lookup (mirror ingest lags ~2-5s). */
  consensusTimestamp?: string;
}

export interface CommitMessage {
  v: 1;
  type: "commit";
  id: string;
  commitment: string;
  alg: string;
}

export interface RevealMessage {
  v: 1;
  type: "reveal";
  id: string;
  seed: string;
  deckHash: string;
  /** What was derived from the seed, with parameters — so third parties can re-derive. */
  product?: { kind: string; [key: string]: unknown };
}

export function makeHederaClient(operatorId: string, operatorKey: string): Client {
  const key = operatorKey.startsWith("0x")
    ? PrivateKey.fromStringECDSA(operatorKey)
    : PrivateKey.fromStringDer(operatorKey);
  return Client.forTestnet().setOperator(AccountId.fromString(operatorId), key);
}

export async function createTopic(client: Client, memo: string): Promise<string> {
  const response = await new TopicCreateTransaction().setTopicMemo(memo).execute(client);
  const receipt = await response.getReceipt(client);
  if (!receipt.topicId) throw new Error("Topic creation returned no topicId");
  return receipt.topicId.toString();
}

export async function submitMessage(
  client: Client,
  topicId: string,
  message: CommitMessage | RevealMessage,
): Promise<HcsAnchor> {
  const response = await new TopicMessageSubmitTransaction()
    .setTopicId(topicId)
    .setMessage(JSON.stringify(message))
    .execute(client);
  const receipt = await response.getReceipt(client);
  return {
    topicId,
    sequenceNumber: receipt.topicSequenceNumber?.toNumber() ?? -1,
  };
}

export interface MirrorMessage {
  consensus_timestamp: string;
  sequence_number: number;
  message: string; // base64
}

/** Read one topic message from the public mirror node (no keys needed). */
export async function fetchTopicMessage(
  topicId: string,
  sequenceNumber: number,
): Promise<{ consensusTimestamp: string; payload: CommitMessage | RevealMessage } | null> {
  const res = await fetch(`${MIRROR_BASE}/topics/${topicId}/messages/${sequenceNumber}`);
  if (!res.ok) return null;
  const data = (await res.json()) as MirrorMessage;
  const decoded = Buffer.from(data.message, "base64").toString("utf8");
  return {
    consensusTimestamp: data.consensus_timestamp,
    payload: JSON.parse(decoded) as CommitMessage | RevealMessage,
  };
}

/** Mirror-node record for the settled payment transaction. */
export async function fetchTransaction(
  transactionId: string,
): Promise<{ consensusTimestamp: string } | null> {
  // Mirror node wants 0.0.x-ssss-nnnnnnnnn instead of 0.0.x@ssss.nnnnnnnnn
  const normalized = transactionId.replace("@", "-").replace(/\.(\d+)$/, "-$1");
  const res = await fetch(`${MIRROR_BASE}/transactions/${normalized}`);
  if (!res.ok) return null;
  const data = (await res.json()) as { transactions?: { consensus_timestamp: string }[] };
  const tx = data.transactions?.[0];
  return tx ? { consensusTimestamp: tx.consensus_timestamp } : null;
}

export function hashscanTopicUrl(topicId: string): string {
  return `https://hashscan.io/testnet/topic/${topicId}`;
}

export function hashscanTxUrl(transactionId: string): string {
  return `https://hashscan.io/testnet/transaction/${transactionId}`;
}
