import { hash } from "node:crypto";
import type { listRelationships } from "./relationships";

export const candidateLimit = 8;

export function judgmentText({ title, body }: { title: string; body: string }) {
  return { title: title.slice(0, 250), body: body.slice(0, 2000) };
}

export function pair(texts: Map<string, ReturnType<typeof judgmentText>>, a: string, b: string) {
  const [firstId, secondId] = a < b ? [a, b] : [b, a];
  const first = texts.get(firstId);
  const second = texts.get(secondId);
  if (!first || !second) return;
  const state = { first, second };
  return { firstId, secondId, state, fingerprint: hash("sha256", JSON.stringify(state)) };
}

type Links = ReturnType<typeof listRelationships>["links"];

export function eligibleJudgments(links: Links) {
  return links.filter(
    ({ decision, evidence }) => !decision && evidence && evidence.rank <= candidateLimit,
  );
}

export function strongJudgment(score: number | undefined) {
  return score !== undefined && score >= 0.7;
}

// Only promote a few strong judgments. Keep remaining discovery slots in local order.
export function promoteJudgments(links: Links, eligible: Links, scores: Map<string, number>) {
  const promoted = eligible
    .filter((link) => strongJudgment(scores.get(link.id)))
    .sort((a, b) => scores.get(b.id)! - scores.get(a.id)!)
    .slice(0, 3);
  const ordered = [...promoted, ...eligible.filter((link) => !promoted.includes(link))];
  let index = 0;
  return links.map((link) => (eligible.includes(link) ? ordered[index++]! : link));
}
