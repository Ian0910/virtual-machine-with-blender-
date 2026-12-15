import { createGateway } from '@ai-sdk/gateway';

export const DEFAULT_MODEL_ID = 'deepseek/deepseek-v4.1-flash-1214';
export const DEFAULT_PLANNER_QA_MODEL_ID = 'openai/gpt-6.3-astra';
export const DEFAULT_IMAGE_MODEL_ID = 'google/gemini-3.1-flash-image';

/**
 * Verified ZDR-compatible image generation models (in priority order) used as
 * automatic fallbacks if the configured primary image model fails.
 */
export const FALLBACK_IMAGE_MODEL_IDS = [
  'google/gemini-2.5-flash-image',
  'microsoft/mai-image-2.7',
  'spacexai/grok-imagine-image-2.0',
] as const;

export function getConfiguredModelId(): string {
  return process.env.AI_MODEL?.trim() || DEFAULT_MODEL_ID;
}

export function getConfiguredPlannerQaModelId(): string {
  return process.env.PLANNER_QA_MODEL?.trim() || DEFAULT_PLANNER_QA_MODEL_ID;
}

export function getConfiguredPlannerQaReasoningEffort():
  | 'low'
  | 'medium'
  | 'high' {
  const raw = process.env.PLANNER_QA_REASONING_EFFORT?.trim().toLowerCase();
  if (raw === 'medium' || raw === 'high') {
    return raw;
  }
  return 'low';
}

export function getConfiguredImageModelId(): string {
  return process.env.IMAGE_MODEL?.trim() || DEFAULT_IMAGE_MODEL_ID;
}

/**
 * Returns the deduplicated ordered list of image models to attempt:
 * configured primary first, followed by verified ZDR fallbacks.
 */
export function getImageModelCandidates(): string[] {
  const primary = getConfiguredImageModelId();
  return Array.from(
    new Set([primary, DEFAULT_IMAGE_MODEL_ID, ...FALLBACK_IMAGE_MODEL_IDS])
  );
}

/**
 * Multimodal language models that generate images via `generateText` + `files`
 * rather than the `imageModel` / `generateImage` API.
 */
export function isLanguageImageModelId(modelId: string): boolean {
  return /^google\/gemini-.*(image|nano-banana)/i.test(modelId.trim());
}

function getGatewayClient() {
  const apiKey = process.env.AI_GATEWAY_API_KEY?.trim();
  if (!apiKey) {
    throw new Error(
      'Missing AI_GATEWAY_API_KEY in environment. Add your Vercel AI Gateway API key to .env.local.'
    );
  }

  const baseURL = process.env.AI_GATEWAY_BASE_URL?.trim();
  return createGateway({
    apiKey,
    ...(baseURL ? { baseURL } : {}),
  });
}

export function getGatewayModel() {
  return getGatewayClient()(getConfiguredModelId());
}

export function getGatewayPlannerQaModel() {
  return getGatewayClient()(getConfiguredPlannerQaModelId());
}

export function getGatewayImageModel(modelId?: string) {
  return getGatewayClient().imageModel(
    modelId?.trim() || getConfiguredImageModelId()
  );
}

export function getGatewayLanguageImageModel(modelId?: string) {
  return getGatewayClient()(modelId?.trim() || getConfiguredImageModelId());
}
