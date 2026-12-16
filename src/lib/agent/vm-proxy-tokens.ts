import crypto from 'node:crypto';
import type { VMProviderType } from '@/lib/sandbox/types';
import { getConfiguredModelId } from './gateway';

export interface VmProxyTokenRecord {
  token: string;
  sandboxId: string;
  allowedModels: string[];
  createdAt: number;
  expiresAt: number;
  maxRequests: number;
  requestsUsed: number;
  revoked: boolean;
}

export interface MintVmProxyTokenOptions {
  sandboxId: string;
  allowedModels?: string[];
  ttlMs?: number;
  maxRequests?: number;
}

export type VerifyVmProxyTokenResult =
  | { ok: true; record: VmProxyTokenRecord }
  | { ok: false; status: 401 | 403 | 429; error: string };

const DEFAULT_TTL_MS = 60 * 60 * 1000; // 1 hour (revoked immediately on exit)
const MAX_TTL_MS = 2 * 60 * 60 * 1000; // 2 hours ceiling
const DEFAULT_MAX_REQUESTS = 150;
const MAX_REQUESTS_CEILING = 300;

// Persist across Next.js dev HMR reloads in the same Node process
const globalForProxy = globalThis as typeof globalThis & {
  __blenderVmProxyTokens?: Map<string, VmProxyTokenRecord>;
};

function getTokenStore(): Map<string, VmProxyTokenRecord> {
  if (!globalForProxy.__blenderVmProxyTokens) {
    globalForProxy.__blenderVmProxyTokens = new Map();
  }
  return globalForProxy.__blenderVmProxyTokens;
}

function pruneExpiredTokens(now = Date.now()): void {
  const store = getTokenStore();
  for (const [key, rec] of store.entries()) {
    if (rec.revoked || rec.expiresAt <= now) {
      store.delete(key);
    }
  }
}

export function getConfiguredOpenCodeModelId(): string {
  return process.env.OPENCODE_MODEL?.trim() || getConfiguredModelId();
}

export function normalizeModelId(raw: string): string {
  const trimmed = raw.trim();
  if (trimmed.startsWith('blender-proxy/')) {
    return trimmed.slice('blender-proxy/'.length);
  }
  return trimmed;
}

/**
 * Mints a short-lived, sandbox-scoped, model-restricted bearer token for
 * OpenCode inside the VM. The real `AI_GATEWAY_API_KEY` never leaves Next.js.
 */
export function mintVmProxyToken(
  options: MintVmProxyTokenOptions
): VmProxyTokenRecord {
  const now = Date.now();
  pruneExpiredTokens(now);

  const ttlMs = Math.min(
    Math.max(options.ttlMs ?? DEFAULT_TTL_MS, 10_000),
    MAX_TTL_MS
  );
  const maxRequests = Math.min(
    Math.max(options.maxRequests ?? DEFAULT_MAX_REQUESTS, 1),
    MAX_REQUESTS_CEILING
  );

  const rawModels =
    options.allowedModels && options.allowedModels.length > 0
      ? options.allowedModels
      : [getConfiguredOpenCodeModelId()];
  const allowedModels = Array.from(
    new Set(rawModels.map(normalizeModelId).filter(Boolean))
  );

  const token = `vmp_${crypto.randomBytes(32).toString('base64url')}`;
  const record: VmProxyTokenRecord = {
    token,
    sandboxId: options.sandboxId,
    allowedModels,
    createdAt: now,
    expiresAt: now + ttlMs,
    maxRequests,
    requestsUsed: 0,
    revoked: false,
  };

  getTokenStore().set(token, record);
  return record;
}

/**
 * Verifies an ephemeral VM proxy token. When `consumeRequest` is true, checks
 * the requested model against the allowlist and increments `requestsUsed`.
 */
export function verifyAndConsumeVmProxyToken(
  token: string,
  options?: {
    requestedModel?: string;
    consumeRequest?: boolean;
    now?: number;
  }
): VerifyVmProxyTokenResult {
  const trimmed = token.trim();
  if (!trimmed) {
    return { ok: false, status: 401, error: 'Missing VM proxy bearer token.' };
  }

  const now = options?.now ?? Date.now();
  const store = getTokenStore();
  const record = store.get(trimmed);

  if (!record || record.revoked) {
    return {
      ok: false,
      status: 401,
      error: 'Invalid or revoked VM proxy token.',
    };
  }

  if (record.expiresAt <= now) {
    store.delete(trimmed);
    return { ok: false, status: 401, error: 'VM proxy token has expired.' };
  }

  if (options?.requestedModel !== undefined) {
    const normalized = normalizeModelId(options.requestedModel);
    if (!normalized || !record.allowedModels.includes(normalized)) {
      return {
        ok: false,
        status: 403,
        error: `Model "${options.requestedModel}" is not allowed for this VM session.`,
      };
    }
  }

  if (options?.consumeRequest !== false) {
    if (record.requestsUsed >= record.maxRequests) {
      return {
        ok: false,
        status: 429,
        error: `VM proxy request limit (${record.maxRequests}) exceeded for this delegation.`,
      };
    }
    record.requestsUsed += 1;
  }

  return { ok: true, record };
}

/**
 * Immediately revokes an ephemeral VM proxy token so it can never be reused.
 */
export function revokeVmProxyToken(token: string): void {
  const store = getTokenStore();
  const rec = store.get(token);
  if (rec) {
    rec.revoked = true;
    store.delete(token);
  }
}

/**
 * Resolves the OpenAI-compatible proxy base URL reachable from inside the VM.
 * Fails closed (returns `null`) for cloud E2B when no public URL is configured,
 * ensuring the raw `AI_GATEWAY_API_KEY` is never leaked into a remote VM.
 */
export function resolveVmProxyBaseUrl(provider: VMProviderType): string | null {
  const explicitPublic = process.env.VM_LLM_PROXY_PUBLIC_URL?.trim();
  if (explicitPublic) {
    const base = explicitPublic.replace(/\/+$/, '');
    return base.endsWith('/api/vm-llm-proxy/v1')
      ? base
      : `${base}/api/vm-llm-proxy/v1`;
  }

  if (provider === 'docker') {
    const dockerOverride = process.env.DOCKER_VM_PROXY_URL?.trim();
    if (dockerOverride) {
      const base = dockerOverride.replace(/\/+$/, '');
      return base.endsWith('/api/vm-llm-proxy/v1')
        ? base
        : `${base}/api/vm-llm-proxy/v1`;
    }
    const port = process.env.PORT?.trim() || '3000';
    return `http://host.docker.internal:${port}/api/vm-llm-proxy/v1`;
  }

  const vercelUrl = process.env.VERCEL_URL?.trim();
  if (vercelUrl) {
    const host = vercelUrl.replace(/^https?:\/\//, '').replace(/\/+$/, '');
    return `https://${host}/api/vm-llm-proxy/v1`;
  }

  return null;
}
