import fs from 'node:fs';
import path from 'node:path';
import { Sandbox, CommandExitError } from '@e2b/desktop';
import {
  BlenderSandbox,
  KeyboardActionParams,
  MouseActionParams,
} from './types';

const REMOTE_DIR = '/tmp/blender-builder';
const REMOTE_ADDON = `${REMOTE_DIR}/blender_mcp_addon.py`;
const REMOTE_CLI = `${REMOTE_DIR}/mcp_cli.py`;
const PREBAKED_CLI = '/opt/blender-builder/mcp_cli.py';
const EXPORT_DIR = '/tmp/exports';

function getSandboxTimeoutMs(): number {
  const parsed = Number(process.env.SANDBOX_TIMEOUT_MS);
  return Number.isFinite(parsed) && parsed >= 60_000 ? parsed : 600_000;
}

function mapKeyForE2b(raw: string): string | string[] {
  if (raw.includes('+')) {
    return raw
      .split('+')
      .map((part) => part.trim().toLowerCase())
      .filter(Boolean);
  }
  return raw;
}

export class E2bBlenderSandbox implements BlenderSandbox {
  readonly id: string;
  readonly provider = 'e2b' as const;
  readonly streamUrl: string | null;
  private readonly desktop: Sandbox;
  private cliPath: string = REMOTE_CLI;

  private constructor(desktop: Sandbox, streamUrl: string | null) {
    this.desktop = desktop;
    this.id = desktop.sandboxId;
    this.streamUrl = streamUrl;
  }

  static async create(
    onProgress?: (message: string) => void
  ): Promise<E2bBlenderSandbox> {
    const apiKey = process.env.E2B_API_KEY?.trim();
    if (!apiKey) {
      throw new Error(
        'Missing E2B_API_KEY in environment. Add E2B_API_KEY to .env.local or switch VM_PROVIDER=docker.'
      );
    }

    const template = process.env.E2B_TEMPLATE_ID?.trim();
    const timeoutMs = getSandboxTimeoutMs();

    onProgress?.(
      template
        ? `Booting pre-baked Blender microVM (${template})...`
        : 'Booting E2B Linux Desktop microVM...'
    );

    const opts = {
      apiKey,
      resolution: [1280, 720] as [number, number],
      timeoutMs,
      requestTimeoutMs: 120_000,
      envs: {
        LIBGL_ALWAYS_SOFTWARE: '1',
      },
    };

    const desktop = template
      ? await Sandbox.create(template, opts)
      : await Sandbox.create(opts);

    onProgress?.('Starting live desktop VNC stream...');
    await desktop.stream.start({ requireAuth: true });
    const authKey = desktop.stream.getAuthKey();
    const streamUrl = desktop.stream.getUrl({
      authKey,
      autoConnect: true,
      resize: 'scale',
    });

    const instance = new E2bBlenderSandbox(desktop, streamUrl);
    await instance.ensureBlenderReady(onProgress);
    return instance;
  }

  static async connect(sandboxId: string): Promise<E2bBlenderSandbox> {
    const apiKey = process.env.E2B_API_KEY?.trim();
    if (!apiKey) {
      throw new Error('Missing E2B_API_KEY in environment.');
    }
    const desktop = await Sandbox.connect(sandboxId, {
      apiKey,
      requestTimeoutMs: 120_000,
    });
    // Extend sandbox lifetime on active reconnection so long complex builds don't expire
    try {
      await desktop.setTimeout(getSandboxTimeoutMs());
    } catch {
      // ignore if timeout extension fails
    }
    return new E2bBlenderSandbox(desktop, null);
  }

  private async resolveCliPath(): Promise<string> {
    if (await this.desktop.files.exists(PREBAKED_CLI)) {
      this.cliPath = PREBAKED_CLI;
      return PREBAKED_CLI;
    }
    this.cliPath = REMOTE_CLI;
    return REMOTE_CLI;
  }

  private async tryPing(): Promise<boolean> {
    try {
      const res = await this.callBlenderMcp<{ ok: boolean }>('ping');
      return Boolean(res?.ok);
    } catch {
      return false;
    }
  }

  async ensureBlenderReady(
    onProgress?: (message: string) => void
  ): Promise<void> {
    await this.resolveCliPath();

    // Fast path: Blender + MCP TCP socket already running
    if (await this.desktop.files.exists(this.cliPath)) {
      if (await this.tryPing()) {
        return;
      }
    }

    // Stage latest MCP addon & CLI scripts into /tmp/blender-builder
    onProgress?.('Staging Blender MCP socket bridge inside VM...');
    const localVmDir = path.join(process.cwd(), 'vm');
    const addonCode = fs.readFileSync(
      path.join(localVmDir, 'blender_mcp_addon.py'),
      'utf-8'
    );
    const cliCode = fs.readFileSync(
      path.join(localVmDir, 'mcp_cli.py'),
      'utf-8'
    );

    await this.desktop.files.makeDir(REMOTE_DIR);
    await this.desktop.files.makeDir(EXPORT_DIR);
    await this.desktop.files.write([
      { path: REMOTE_ADDON, data: addonCode },
      { path: REMOTE_CLI, data: cliCode },
    ]);
    this.cliPath = REMOTE_CLI;

    // Ensure Blender binary is installed (instant if using custom template; auto-installs on stock E2B desktop)
    const hasBlender = await this.checkCommand('command -v blender');
    if (!hasBlender) {
      onProgress?.(
        'Installing Blender inside VM (first-run bootstrap; run `npm run vm:build-e2b` later for 1.5s boots)...'
      );
      await this.desktop.commands.run(
        'sudo apt-get update -qq && sudo DEBIAN_FRONTEND=noninteractive apt-get install -y -qq blender xdotool libgl1-mesa-dri',
        { timeoutMs: 0, requestTimeoutMs: 300_000 }
      );
    }

    // Launch Blender GUI on the virtual desktop display with MCP socket bridge
    onProgress?.('Launching Blender GUI on virtual desktop...');
    const display = this.desktop.display || ':0';
    await this.desktop.commands.run(
      `DISPLAY=${display} LIBGL_ALWAYS_SOFTWARE=1 blender --window-geometry 0 0 1280 720 --no-window-focus --python ${REMOTE_ADDON} >/tmp/blender.log 2>&1`,
      { background: true }
    );

    // Poll MCP socket until Blender's main UI loop responds
    const deadline = Date.now() + 30_000;
    while (Date.now() < deadline) {
      if (await this.tryPing()) {
        onProgress?.('Blender GUI & MCP socket ready!');
        return;
      }
      await this.desktop.wait(600);
    }

    let logTail = '';
    try {
      const logRes = await this.desktop.commands.run('tail -n 30 /tmp/blender.log');
      logTail = logRes.stdout;
    } catch {
      // ignore
    }
    throw new Error(
      `Blender MCP socket did not become ready within 30s. Log:\n${logTail}`
    );
  }

  private async checkCommand(cmd: string): Promise<boolean> {
    try {
      const res = await this.desktop.commands.run(cmd);
      return res.exitCode === 0;
    } catch {
      return false;
    }
  }

  async desktopScreenshot(): Promise<Buffer> {
    const bytes = await this.desktop.screenshot('bytes');
    return Buffer.from(bytes);
  }

  async mouseAction(params: MouseActionParams): Promise<string> {
    const { action, x, y, endX, endY, deltaY } = params;
    switch (action) {
      case 'move':
        await this.desktop.moveMouse(x, y);
        return `Moved cursor to (${x}, ${y})`;
      case 'left_click':
        await this.desktop.leftClick(x, y);
        return `Left-clicked at (${x}, ${y})`;
      case 'right_click':
        await this.desktop.rightClick(x, y);
        return `Right-clicked at (${x}, ${y})`;
      case 'middle_click':
        await this.desktop.middleClick(x, y);
        return `Middle-clicked at (${x}, ${y})`;
      case 'double_click':
        await this.desktop.doubleClick(x, y);
        return `Double-clicked at (${x}, ${y})`;
      case 'drag': {
        const tx = endX ?? x;
        const ty = endY ?? y;
        await this.desktop.drag([x, y], [tx, ty]);
        return `Dragged from (${x}, ${y}) to (${tx}, ${ty})`;
      }
      case 'scroll': {
        await this.desktop.moveMouse(x, y);
        const dir = (deltaY ?? -1) < 0 ? 'up' : 'down';
        const ticks = Math.min(Math.max(Math.abs(Math.round(deltaY ?? 2)), 1), 10);
        await this.desktop.scroll(dir, ticks);
        return `Scrolled ${dir} (${ticks}) at (${x}, ${y})`;
      }
    }
  }

  async keyboardAction(params: KeyboardActionParams): Promise<string> {
    if (params.mode === 'type') {
      await this.desktop.write(params.value);
      return `Typed "${params.value}"`;
    }
    const mapped = mapKeyForE2b(params.value);
    await this.desktop.press(mapped);
    return `Pressed key ${params.value}`;
  }

  async callBlenderMcp<T = unknown>(
    command: string,
    params: Record<string, unknown> = {}
  ): Promise<T> {
    const payloadB64 = Buffer.from(
      JSON.stringify({ command, params }),
      'utf-8'
    ).toString('base64');

    let stdout = '';
    let stderr = '';
    try {
      const res = await this.desktop.commands.run(
        `python3 ${this.cliPath} ${payloadB64}`,
        { timeoutMs: 0, requestTimeoutMs: 300_000 }
      );
      stdout = res.stdout;
      stderr = res.stderr;
    } catch (err) {
      if (err instanceof CommandExitError) {
        stdout = err.stdout;
        stderr = err.stderr;
      } else {
        throw err;
      }
    }

    const trimmed = stdout.trim();
    if (!trimmed) {
      throw new Error(
        `Empty response from Blender MCP '${command}'. Stderr: ${stderr}`
      );
    }

    const lastLine = trimmed.split('\n').pop() || trimmed;
    const parsed = JSON.parse(lastLine) as {
      status: 'ok' | 'error';
      result?: T;
      error?: string;
    };

    if (parsed.status !== 'ok') {
      throw new Error(parsed.error || `Blender MCP '${command}' failed`);
    }
    return parsed.result as T;
  }

  async readExportedFile(format: 'glb' | 'blend'): Promise<Uint8Array> {
    const filename = format === 'blend' ? 'model.blend' : 'model.glb';
    const remotePath = `${EXPORT_DIR}/${filename}`;
    const exists = await this.desktop.files.exists(remotePath);
    if (!exists) {
      throw new Error(
        `Exported file ${remotePath} does not exist yet in VM. Run blender_export_files first.`
      );
    }
    return await this.desktop.files.read(remotePath, { format: 'bytes' });
  }

  async kill(): Promise<void> {
    await this.desktop.kill();
  }
}
