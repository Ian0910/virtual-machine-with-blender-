import {
  BlenderSandbox,
  KeyboardActionParams,
  MouseActionParams,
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
