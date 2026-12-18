import * as z from "zod";
import { canonicalizeLabels } from "./labels.ts";

export const ENRICHMENT_ERROR_CODES = [
  "configuration_missing",
  "provider_timeout",
  "provider_rejected",
  "invalid_provider_json",
  "invalid_provider_output",
  "unknown",
] as const;

export const enrichmentErrorCodeSchema = z.enum(ENRICHMENT_ERROR_CODES);

export type EnrichmentErrorCode = z.infer<typeof enrichmentErrorCodeSchema>;

export const enrichmentUsageSchema = z
  .object({
    promptTokens: z.number().int().nonnegative().nullable(),
    completionTokens: z.number().int().nonnegative().nullable(),
    totalTokens: z.number().int().nonnegative().nullable(),
    providerCost: z.number().finite().nonnegative().nullable(),
  })
  .strict();

export type EnrichmentUsage = z.infer<typeof enrichmentUsageSchema>;

export type EnrichmentAttemptStarted = {
  id: string;
  provider: string;
  model: string;
  promptVersion: string;
  inputCharacterCount: number;
  existingTagCount: number;
  titleSource?: "generated" | "supplied";
  explorationSessionId?: string;
  explorationRunId?: string;
};

export type EnrichmentAttemptCompleted = EnrichmentAttemptStarted & {
  latencyMs: number;
  usage: EnrichmentUsage;
};

export type EnrichmentAttemptSucceeded = EnrichmentAttemptCompleted & {
  generatedTitleFingerprint: string | null;
  generatedTagFingerprints: string[] | null;
  generatedTagCount: number;
  vocabularyReuseCount: number;
};

export type EnrichmentAttemptFailed = EnrichmentAttemptCompleted & {
  errorCode: EnrichmentErrorCode;
};

export function normalizeAnalyticsTags(labels: string[]): string[] {
  return canonicalizeLabels(labels).map((label) => label.toLowerCase());
}
