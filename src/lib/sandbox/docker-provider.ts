import {
  CommandExecResult,
  CreativeSandbox,
  DesktopAppName,
  KeyboardActionParams,
  MediaInspectionResult,
  MouseActionParams,
  WorkspaceFileEntry,
  normalizeWorkspacePath,
} from './types';

function getWorkerHeaders(contentType = 'application/json'): Record<string, string> {
  const headers: Record<string, string> = {};
  if (contentType) {
    headers['Content-Type'] = contentType;
  }
  const secret = process.env.DOCKER_VM_WORKER_SECRET?.trim();
  if (secret) {
    headers['Authorization'] = `Bearer ${secret}`;
  }
  return headers;
}

export class DockerBlenderSandbox implements CreativeSandbox {
  readonly id: string;
  readonly provider = 'docker' as const;
  streamUrl: string | null;
  private readonly baseUrl: string;

  constructor(
    baseUrl: string,
    id = 'docker-local',
    streamUrl: string | null = null
  ) {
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
    const data = (await res.json()) as {
      sandboxId?: string;
      streamUrl?: string;
    };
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

  async ensureWorkspaceReady(
    onProgress?: (message: string) => void
  ): Promise<void> {
    onProgress?.('Connecting to Docker Creative VM workspace...');
    const res = await fetch(`${this.baseUrl}/health`, {
      headers: getWorkerHeaders(),
    });
    if (!res.ok) {
      throw new Error(`Docker VM worker health check failed (${res.status})`);
    }
  }

  async isBlenderRunning(): Promise<boolean> {
    try {
      const res = await fetch(`${this.baseUrl}/blender/status`, {
        headers: getWorkerHeaders(),
      });
      if (!res.ok) return false;
      const data = (await res.json()) as { running?: boolean };
      return Boolean(data.running);
    } catch {
      return false;
    }
  }

  async ensureBlenderReady(
    onProgress?: (message: string) => void
  ): Promise<void> {
    onProgress?.('Starting Blender GUI & MCP bridge in Docker VM...');
    await this.callBlenderMcp('ping');
  }

  async ensureToolInstalled(_binary: string): Promise<void> {
    // Pre-baked into Docker creative VM image
  }

  async execCommand(
    command: string,
    opts?: { cwd?: string; timeoutMs?: number }
  ): Promise<CommandExecResult> {
    const res = await fetch(`${this.baseUrl}/exec`, {
      method: 'POST',
      headers: getWorkerHeaders(),
      body: JSON.stringify({
        command,
        cwd: opts?.cwd ? normalizeWorkspacePath(opts.cwd) : '/workspace',
        timeoutMs: opts?.timeoutMs ?? 120_000,
      }),
    });
    const data = (await res.json()) as CommandExecResult & { error?: string };
    if (!res.ok) {
      throw new Error(data.error || `Docker exec failed (${res.status})`);
    }
    return data;
  }

  async listWorkspaceFiles(): Promise<WorkspaceFileEntry[]> {
    const res = await fetch(`${this.baseUrl}/files/list`, {
      headers: getWorkerHeaders(),
    });
    if (!res.ok) {
      throw new Error(`Failed to list workspace files (${res.status})`);
    }
    const data = (await res.json()) as { files?: WorkspaceFileEntry[] };
    return data.files || [];
  }

  async readWorkspaceFile(remotePath: string): Promise<Uint8Array> {
    const safePath = normalizeWorkspacePath(remotePath);
    const res = await fetch(
      `${this.baseUrl}/files/read?path=${encodeURIComponent(safePath)}`,
      { headers: getWorkerHeaders('') }
    );
    if (!res.ok) {
      const errText = await res.text();
      throw new Error(`Failed to read ${safePath}: ${errText}`);
    }
    return new Uint8Array(await res.arrayBuffer());
  }

  async writeWorkspaceFile(
    remotePath: string,
    data: Uint8Array | string
  ): Promise<WorkspaceFileEntry> {
    const safePath = normalizeWorkspacePath(remotePath);
    const isString = typeof data === 'string';
    const res = await fetch(
      `${this.baseUrl}/files/write?path=${encodeURIComponent(safePath)}`,
      {
        method: 'POST',
        headers: getWorkerHeaders(
          isString ? 'application/json' : 'application/octet-stream'
        ),
        body: isString
          ? JSON.stringify({ path: safePath, content: data, encoding: 'utf-8' })
          : Buffer.from(data),
      }
    );
    const json = (await res.json()) as {
      ok?: boolean;
      file?: WorkspaceFileEntry;
      error?: string;
    };
    if (!res.ok || !json.file) {
      throw new Error(json.error || `Failed to write ${safePath}`);
    }
    return json.file;
  }

  async inspectMedia(remotePath: string): Promise<MediaInspectionResult> {
    const safePath = normalizeWorkspacePath(remotePath);
    const res = await fetch(`${this.baseUrl}/media/inspect`, {
      method: 'POST',
      headers: getWorkerHeaders(),
      body: JSON.stringify({ path: safePath }),
    });
    const data = (await res.json()) as {
      status?: string;
      result?: MediaInspectionResult;
      error?: string;
    };
    if (!res.ok || data.status !== 'ok' || !data.result) {
      throw new Error(data.error || `Media inspection failed for ${safePath}`);
    }
    return data.result;
  }

  async openDesktopApp(
    app: DesktopAppName,
    targetFile?: string
  ): Promise<string> {
    const res = await fetch(`${this.baseUrl}/app/open`, {
      method: 'POST',
      headers: getWorkerHeaders(),
      body: JSON.stringify({
        app,
        targetFile: targetFile ? normalizeWorkspacePath(targetFile) : '',
      }),
    });
    const data = (await res.json()) as { message?: string; error?: string };
    if (!res.ok) {
      throw new Error(data.error || `Failed to open ${app}`);
    }
    return data.message || `Launched ${app}`;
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
      headers: getWorkerHeaders(''),
    });
    if (!res.ok) {
      const errText = await res.text();
      throw new Error(`Exported .${format} file not available: ${errText}`);
    }
    const ab = await res.arrayBuffer();
    return new Uint8Array(ab);
  }

  async kill(): Promise<void> {
    // Self-hosted persistent worker preserves container lifecycle
  }
}
