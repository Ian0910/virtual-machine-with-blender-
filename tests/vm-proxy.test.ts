import { afterEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';
import {
  mintVmProxyToken,
  resolveVmProxyBaseUrl,
  revokeVmProxyToken,
  verifyAndConsumeVmProxyToken,
} from '../src/lib/agent/vm-proxy-tokens';
import { GET, POST } from '../src/app/api/vm-llm-proxy/v1/[...path]/route';
import { executeAgentTool, ToolExecutionContext } from '../src/lib/agent/tools';
import type { BlenderSandbox } from '../src/lib/sandbox/types';

describe('VM Proxy Ephemeral Token Security', () => {
  const originalEnv = { ...process.env };

  afterEach(() => {
    process.env = { ...originalEnv };
    vi.restoreAllMocks();
  });

  it('enforces model allowlist, request cap, TTL, and immediate revocation', () => {
    const rec = mintVmProxyToken({
      sandboxId: 'docker-local',
      allowedModels: ['deepseek/deepseek-v4.1-flash-1214'],
      ttlMs: 60_000,
      maxRequests: 2,
    });

    expect(rec.token.startsWith('vmp_')).toBe(true);

    // Rejects unauthorized model
    const forbidden = verifyAndConsumeVmProxyToken(rec.token, {
      requestedModel: 'anthropic/claude-opus-4',
    });
    expect(forbidden.ok).toBe(false);
    if (!forbidden.ok) {
      expect(forbidden.status).toBe(403);
    }

    // Allows configured model (including blender-proxy/ prefix) up to maxRequests
    expect(
      verifyAndConsumeVmProxyToken(rec.token, {
        requestedModel: 'blender-proxy/deepseek/deepseek-v4.1-flash-1214',
      }).ok
    ).toBe(true);
    expect(
      verifyAndConsumeVmProxyToken(rec.token, {
        requestedModel: 'deepseek/deepseek-v4.1-flash-1214',
      }).ok
    ).toBe(true);

    // 3rd request hits rate limit (429)
    const rateLimited = verifyAndConsumeVmProxyToken(rec.token, {
      requestedModel: 'deepseek/deepseek-v4.1-flash-1214',
    });
    expect(rateLimited.ok).toBe(false);
    if (!rateLimited.ok) {
      expect(rateLimited.status).toBe(429);
    }

    // Immediate revocation invalidates token
    revokeVmProxyToken(rec.token);
    const revoked = verifyAndConsumeVmProxyToken(rec.token, {
      consumeRequest: false,
    });
    expect(revoked.ok).toBe(false);
    if (!revoked.ok) {
      expect(revoked.status).toBe(401);
    }
  });

  it('resolves Docker proxy URL by default and fails closed for E2B without a public URL', () => {
    delete process.env.VM_LLM_PROXY_PUBLIC_URL;
    delete process.env.DOCKER_VM_PROXY_URL;
    delete process.env.VERCEL_URL;
    delete process.env.PORT;

    expect(resolveVmProxyBaseUrl('docker')).toBe(
      'http://host.docker.internal:3000/api/vm-llm-proxy/v1'
    );
    expect(resolveVmProxyBaseUrl('e2b')).toBeNull();

    process.env.VM_LLM_PROXY_PUBLIC_URL = 'https://studio.example.com/';
    expect(resolveVmProxyBaseUrl('e2b')).toBe(
      'https://studio.example.com/api/vm-llm-proxy/v1'
    );
  });

  it('proxies authorized chat completions with server-side AI_GATEWAY_API_KEY and never leaks it', async () => {
    process.env.AI_GATEWAY_API_KEY = 'super-secret-gateway-key-12345';
    const rec = mintVmProxyToken({
      sandboxId: 'docker-local',
      allowedModels: ['deepseek/deepseek-v4.1-flash-1214'],
    });

    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          id: 'chatcmpl-1',
          choices: [{ message: { role: 'assistant', content: 'ok' } }],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      )
    );

    const modelsReq = new NextRequest(
      'http://localhost:3000/api/vm-llm-proxy/v1/models',
      {
        headers: { Authorization: `Bearer ${rec.token}` },
      }
    );
    const modelsRes = await GET(modelsReq, {
      params: Promise.resolve({ path: ['models'] }),
    });
    expect(modelsRes.status).toBe(200);
    const modelsJson = (await modelsRes.json()) as {
      data: Array<{ id: string }>;
    };
    expect(modelsJson.data[0].id).toBe('deepseek/deepseek-v4.1-flash-1214');

    const chatReq = new NextRequest(
      'http://localhost:3000/api/vm-llm-proxy/v1/chat/completions',
      {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${rec.token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          model: 'blender-proxy/deepseek/deepseek-v4.1-flash-1214',
          messages: [{ role: 'user', content: 'hi' }],
          max_tokens: 999999,
        }),
      }
    );
    const chatRes = await POST(chatReq, {
      params: Promise.resolve({ path: ['chat', 'completions'] }),
    });
    expect(chatRes.status).toBe(200);
    expect(fetchSpy).toHaveBeenCalledTimes(1);

    const [, init] = fetchSpy.mock.calls[0];
    expect((init?.headers as Record<string, string>).Authorization).toBe(
      'Bearer super-secret-gateway-key-12345'
    );
    const sentBody = JSON.parse(String(init?.body)) as {
      model: string;
      max_tokens: number;
    };
    expect(sentBody.model).toBe('deepseek/deepseek-v4.1-flash-1214');
    expect(sentBody.max_tokens).toBe(8192);

    revokeVmProxyToken(rec.token);
  });

  it('delegate_to_opencode revokes ephemeral token even if runOpenCode throws', async () => {
    delete process.env.VM_LLM_PROXY_PUBLIC_URL;
    let capturedToken = '';

    const mockSandbox: BlenderSandbox = {
      id: 'docker-local',
      provider: 'docker',
      streamUrl: null,
      ensureBlenderReady: vi.fn(async () => {}),
      desktopScreenshot: vi.fn(async () => Buffer.from('')),
      mouseAction: vi.fn(async () => ''),
      keyboardAction: vi.fn(async () => ''),
      callBlenderMcp: vi.fn(async () => ({})) as BlenderSandbox['callBlenderMcp'],
      runOpenCode: vi.fn(async (params) => {
        capturedToken = params.proxyToken;
        // Token must be valid while OpenCode is running
        expect(
          verifyAndConsumeVmProxyToken(capturedToken, { consumeRequest: false })
            .ok
        ).toBe(true);
        throw new Error('simulated crash');
      }),
      readExportedFile: vi.fn(async () => new Uint8Array()),
      kill: vi.fn(async () => {}),
    };

    const ctx: ToolExecutionContext = {
      step: 1,
      sandbox: mockSandbox,
      emit: vi.fn(),
      hasModifiedScene: false,
      hasExportedFiles: false,
    };

    const outcome = await executeAgentTool(
      'delegate_to_opencode',
      {
        target_collection: 'Part_Wheels',
        task: 'Build four rubber wheels at Z=0.0',
      },
      ctx
    );

    expect(outcome.isError).toBe(true);
    expect(capturedToken).toMatch(/^vmp_/);
    // Token must be revoked immediately in finally
    const after = verifyAndConsumeVmProxyToken(capturedToken, {
      consumeRequest: false,
    });
    expect(after.ok).toBe(false);
  });
});
