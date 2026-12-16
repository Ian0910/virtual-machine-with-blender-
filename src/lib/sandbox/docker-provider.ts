import http from 'node:http';
import https from 'node:https';
import {
  BlenderSandbox,
  KeyboardActionParams,
  MouseActionParams,
  OpenCodeRunParams,
  OpenCodeRunResult,
} from './types';

function getWorkerHeaders(): Record<string, string> {
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
  };
  const secret = process.env.DOCKER_VM_WORKER_SECRET?.trim();
  if (secret) {
    headers['Authorization'] = `Bearer ${secret}`;
  }
  return headers;
}

export class DockerBlenderSandbox implements BlenderSandbox {
  readonly id: string;
  readonly provider = 'docker' as const;
  streamUrl: string | null;
  private readonly baseUrl: string;

  constructor(baseUrl: string, id = 'docker-local', streamUrl: string | null = null) {
    this.baseUrl = baseUrl.replace(/\/+$/, '');
    this.id = id;
    this.streamUrl = streamUrl;
  }

  static async create(): Promise<DockerBlenderSandbox> {
    const baseUrl =
      process.env.DOCKER_VM_WORKER_URL?.trim() || 'http://localhost:8080';
    const res = await fetch(`${baseUrl.replace(/\/+$/, '')}/session`, {
      method: 'POST',
      headers: getWorkerHeaders(),
      body: JSON.stringify({}),
    });
    if (!res.ok) {
      const text = await res.text();
      throw new Error(`Docker VM worker failed (${res.status}): ${text}`);
    }
    const data = (await res.json()) as { sandboxId?: string; streamUrl?: string };
    return new DockerBlenderSandbox(
      baseUrl,
      data.sandboxId || 'docker-local',
      data.streamUrl || null
    );
  }

  static async connect(sandboxId: string): Promise<DockerBlenderSandbox> {
    const baseUrl =
      process.env.DOCKER_VM_WORKER_URL?.trim() || 'http://localhost:8080';
    const res = await fetch(`${baseUrl.replace(/\/+$/, '')}/health`, {
      headers: getWorkerHeaders(),
    });
    let streamUrl: string | null = null;
    if (res.ok) {
      const data = (await res.json()) as { streamUrl?: string };
      streamUrl = data.streamUrl || null;
    }
    return new DockerBlenderSandbox(baseUrl, sandboxId, streamUrl);
  }

  async ensureBlenderReady(onProgress?: (message: string) => void): Promise<void> {
    onProgress?.('Connecting to Docker Blender VM worker...');
    await this.callBlenderMcp('ping');
  }

  async desktopScreenshot(): Promise<Buffer> {
    const res = await fetch(`${this.baseUrl}/screenshot`, {
      headers: getWorkerHeaders(),
    });
    if (!res.ok) {
      throw new Error(`Docker screenshot failed (${res.status})`);
    }
    const data = (await res.json()) as { image_base64: string };
    return Buffer.from(data.image_base64, 'base64');
  }

  async mouseAction(params: MouseActionParams): Promise<string> {
    const res = await fetch(`${this.baseUrl}/mouse`, {
      method: 'POST',
      headers: getWorkerHeaders(),
      body: JSON.stringify(params),
    });
    if (!res.ok) {
      throw new Error(`Docker mouse action failed (${res.status})`);
    }
    return `Executed ${params.action} at (${params.x}, ${params.y})`;
  }

  async keyboardAction(params: KeyboardActionParams): Promise<string> {
    const res = await fetch(`${this.baseUrl}/keyboard`, {
      method: 'POST',
      headers: getWorkerHeaders(),
      body: JSON.stringify(params),
    });
    if (!res.ok) {
      throw new Error(`Docker keyboard action failed (${res.status})`);
    }
    return `Executed keyboard ${params.mode}: ${params.value}`;
  }

  async callBlenderMcp<T = unknown>(
    command: string,
    params: Record<string, unknown> = {}
  ): Promise<T> {
    const res = await fetch(`${this.baseUrl}/mcp`, {
      method: 'POST',
      headers: getWorkerHeaders(),
      body: JSON.stringify({ command, params }),
    });
    const data = (await res.json()) as {
      status?: string;
      result?: T;
      error?: string;
    };
    if (!res.ok || data.status !== 'ok') {
      throw new Error(data.error || `Blender MCP '${command}' failed`);
    }
    return data.result as T;
  }

  async runOpenCode(params: OpenCodeRunParams): Promise<OpenCodeRunResult> {
    const payload = JSON.stringify({
      prompt: params.prompt,
      model: params.model,
      proxyBaseUrl: params.proxyBaseUrl,
      proxyToken: params.proxyToken,
      ...(params.timeoutMs ? { timeoutMs: params.timeoutMs } : {}),
    });

    const targetUrl = new URL(`${this.baseUrl}/opencode`);
    const transport = targetUrl.protocol === 'https:' ? https : http;
    const headers: Record<string, string> = {
      ...getWorkerHeaders(),
      'Content-Length': String(Buffer.byteLength(payload)),
    };

    const { statusCode, rawBody } = await new Promise<{
      statusCode: number;
      rawBody: string;
    }>((resolve, reject) => {
      const req = transport.request(
        targetUrl,
        {
          method: 'POST',
          headers,
          timeout: 0,
        },
        (res) => {
          res.setTimeout(0);
          const chunks: Buffer[] = [];
          res.on('data', (chunk: Buffer) => chunks.push(chunk));
          res.on('end', () => {
            resolve({
              statusCode: res.statusCode ?? 500,
              rawBody: Buffer.concat(chunks).toString('utf-8'),
            });
          });
        }
      );
      req.setTimeout(0);
      req.on('error', reject);
      req.write(payload);
      req.end();
    });

    const data = JSON.parse(rawBody || '{}') as {
      status?: string;
      exitCode?: number;
      output?: string;
      stderr?: string;
      error?: string;
    };
    if (statusCode < 200 || statusCode >= 300) {
      throw new Error(
        data.error || `Docker OpenCode endpoint failed (${statusCode})`
      );
    }
    return {
      exitCode: data.exitCode ?? (data.status === 'ok' ? 0 : 1),
      output: data.output ?? '',
      stderr: data.stderr ?? '',
    };
  }

  async readExportedFile(format: 'glb' | 'blend'): Promise<Uint8Array> {
    const res = await fetch(`${this.baseUrl}/download?format=${format}`, {
      headers: getWorkerHeaders(),
    });
    if (!res.ok) {
      const errText = await res.text();
      throw new Error(`Exported .${format} file not available: ${errText}`);
    }
    const ab = await res.arrayBuffer();
    return new Uint8Array(ab);
  }

  async kill(): Promise<void> {
    // Self-hosted persistent worker resets scene rather than destroying container
  }
}
