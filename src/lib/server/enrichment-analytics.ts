import { ANALYTICS_FINGERPRINT_KEY } from "$app/env/private";
import { createHmac } from "node:crypto";
import * as z from "zod";
import type { LabelDefinition } from "#lib/labels.js";
import {
  normalizeAnalyticsTags,
  type EnrichmentAttemptStarted,
  type EnrichmentAttemptSucceeded,
} from "#lib/enrichment-analytics.js";
import type { EnrichmentInput, EnrichmentOutput } from "#lib/enrichment.js";
import {
  ENRICHMENT_MODEL,
  ENRICHMENT_PROMPT_VERSION,
  ENRICHMENT_PROVIDER,
  type EnrichmentExecution,
} from "./enrichment";
import { LABEL_MODEL } from "./label-selection";

const fingerprintKeySchema = z.string().min(32).nullable().catch(null);

function fingerprint(value: string, key: string): string {
  return createHmac("sha256", key).update(value).digest("base64url");
}

function fingerprintTitle(title: string, key: string): string {
  return fingerprint(title.trim(), key);
}

function fingerprintTags(tags: string[], key: string): string[] {
  return normalizeAnalyticsTags(tags).map((tag) => fingerprint(tag, key));
}

export function buildAttemptStarted(
  attemptId: string,
  input: EnrichmentInput,
  vocabulary: LabelDefinition[],
): EnrichmentAttemptStarted {
  return {
    id: attemptId,
    provider: input.title ? "typesafe" : ENRICHMENT_PROVIDER,
    model: input.title ? LABEL_MODEL : ENRICHMENT_MODEL,
    titleSource: input.title ? "supplied" : "generated",
    ...(input.exploration
      ? {
          explorationSessionId: input.exploration.sessionId,
          explorationRunId: input.exploration.runId,
        }
      : {}),
    promptVersion: ENRICHMENT_PROMPT_VERSION,
    inputCharacterCount: input.description.length,
    existingTagCount: vocabulary.length,
  };
}

export function buildAttemptSucceeded(
  started: EnrichmentAttemptStarted,
  vocabularyDefinitions: LabelDefinition[],
  output: EnrichmentOutput,
  execution: EnrichmentExecution,
  fingerprintKeyValue: string | undefined = ANALYTICS_FINGERPRINT_KEY,
): EnrichmentAttemptSucceeded {
  const key = fingerprintKeySchema.parse(fingerprintKeyValue);
  const generatedLabels = [...output.tags, ...output.topics];
  const normalizedGeneratedTags = normalizeAnalyticsTags(generatedLabels);
  const vocabulary = new Set(normalizeAnalyticsTags(vocabularyDefinitions.map(({ name }) => name)));

  return {
    ...started,
    latencyMs: execution.latencyMs,
    usage: execution.usage,
    generatedTitleFingerprint: key ? fingerprintTitle(output.title, key) : null,
    generatedTagFingerprints: key ? fingerprintTags(generatedLabels, key) : null,
    generatedTagCount: normalizedGeneratedTags.length,
    vocabularyReuseCount: normalizedGeneratedTags.filter((tag) => vocabulary.has(tag)).length,
  };
}

export function hasAnalyticsFingerprintKey(
  fingerprintKeyValue: string | undefined = ANALYTICS_FINGERPRINT_KEY,
): boolean {
  return fingerprintKeySchema.parse(fingerprintKeyValue) !== null;
}

export function reportAnalyticsFailure(operation: string): void {
  console.error(`AI enrichment analytics operation failed: ${operation}`);
}
