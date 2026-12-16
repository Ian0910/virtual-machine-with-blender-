import { NextRequest } from 'next/server';
import {
  normalizeModelId,
  verifyAndConsumeVmProxyToken,
} from '@/lib/agent/vm-proxy-tokens';

export const dynamic = 'force-dynamic';
export const maxDuration = 120;

const DEFAULT_UPSTREAM_OPENAI_BASE = 'https://ai-gateway.vercel.sh/v1';
const MAX_COMPLETION_TOKENS_CAP = 8192;

function extractBearerToken(req: NextRequest): string {
  const header = req.headers.get('authorization') || '';
  const match = header.match(/^Bearer\s+(.+)$/i);
  return match ? match[1].trim() : '';
}

function getUpstreamBaseUrl(): string {
  const custom = process.env.AI_GATEWAY_OPENAI_BASE_URL?.trim();
  if (custom) {
    return custom.replace(/\/+$/, '');
  }
  return DEFAULT_UPSTREAM_OPENAI_BASE;
}

function jsonError(status: number, message: string): Response {
  return new Response(
    JSON.stringify({
      error: {
        message,
        type: 'vm_proxy_error',
      },
    }),
    {
      status,
      headers: { 'Content-Type': 'application/json; charset=utf-8' },
    }
  );
}

export async function GET(
  req: NextRequest,
  context: { params: Promise<{ path: string[] }> }
): Promise<Response> {
  const { path } = await context.params;
  const subPath = path.join('/');

  if (subPath !== 'models') {
    return jsonError(404, `Unsupported proxy GET path: /${subPath}`);
  }

  const token = extractBearerToken(req);
  const auth = verifyAndConsumeVmProxyToken(token, { consumeRequest: false });
  if (!auth.ok) {
    return jsonError(auth.status, auth.error);
  }

  return new Response(
    JSON.stringify({
      object: 'list',
      data: auth.record.allowedModels.map((id) => ({
        id,
        object: 'model',
        owned_by: 'vercel-ai-gateway-proxy',
      })),
    }),
    {
      status: 200,
      headers: { 'Content-Type': 'application/json; charset=utf-8' },
    }
  );
}

export async function POST(
  req: NextRequest,
  context: { params: Promise<{ path: string[] }> }
): Promise<Response> {
  const { path } = await context.params;
  const subPath = path.join('/');

  if (subPath !== 'chat/completions') {
    return jsonError(404, `Unsupported proxy POST path: /${subPath}`);
  }

  const upstreamApiKey = process.env.AI_GATEWAY_API_KEY?.trim();
  if (!upstreamApiKey) {
    return jsonError(
      500,
      'Server is missing AI_GATEWAY_API_KEY configuration.'
    );
  }

  let body: Record<string, unknown>;
  try {
    body = (await req.json()) as Record<string, unknown>;
  } catch {
    return jsonError(400, 'Invalid JSON request body.');
  }

  const requestedModel =
    typeof body.model === 'string' ? body.model : '';

  const token = extractBearerToken(req);
  const auth = verifyAndConsumeVmProxyToken(token, {
    requestedModel,
    consumeRequest: true,
  });
  if (!auth.ok) {
    return jsonError(auth.status, auth.error);
  }

  // Normalize model ID and enforce a safe max_tokens ceiling
  const sanitizedBody: Record<string, unknown> = {
    ...body,
    model: normalizeModelId(requestedModel),
  };

  if (
    typeof sanitizedBody.max_tokens === 'number' &&
    sanitizedBody.max_tokens > MAX_COMPLETION_TOKENS_CAP
  ) {
    sanitizedBody.max_tokens = MAX_COMPLETION_TOKENS_CAP;
  }
  if (
    typeof sanitizedBody.max_completion_tokens === 'number' &&
    sanitizedBody.max_completion_tokens > MAX_COMPLETION_TOKENS_CAP
  ) {
    sanitizedBody.max_completion_tokens = MAX_COMPLETION_TOKENS_CAP;
  }

  const upstreamUrl = `${getUpstreamBaseUrl()}/chat/completions`;

  try {
    const upstreamRes = await fetch(upstreamUrl, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${upstreamApiKey}`,
      },
      body: JSON.stringify(sanitizedBody),
      signal: req.signal,
    });

    const contentType =
      upstreamRes.headers.get('content-type') ||
      'application/json; charset=utf-8';

    // Stream response directly back to OpenCode without leaking any server secrets
    return new Response(upstreamRes.body, {
      status: upstreamRes.status,
      headers: {
        'Content-Type': contentType,
        'Cache-Control': 'no-cache, no-transform',
      },
    });
  } catch (err) {
    const rawMsg = err instanceof Error ? err.message : String(err);
    // Ensure upstream API key can never appear in any error message
    const safeMsg = rawMsg.replaceAll(upstreamApiKey, '[REDACTED]');
    return jsonError(502, `Upstream AI Gateway request failed: ${safeMsg}`);
  }
}
