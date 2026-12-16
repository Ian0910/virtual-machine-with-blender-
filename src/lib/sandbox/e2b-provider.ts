import fs from 'node:fs';
import path from 'node:path';
import { Sandbox, CommandExitError } from '@e2b/desktop';
import {
  CommandExecResult,
  CreativeSandbox,
  DesktopAppName,
  KeyboardActionParams,
  MediaInspectionResult,
  MouseActionParams,
  WorkspaceFileEntry,
  classifyMediaKind,
  guessMimeType,
  normalizeWorkspacePath,
} from './types';

const REMOTE_DIR = '/tmp/blender-builder';
const REMOTE_ADDON = `${REMOTE_DIR}/blender_mcp_addon.py`;
const REMOTE_CLI = `${REMOTE_DIR}/mcp_cli.py`;
const REMOTE_INSPECTOR = `${REMOTE_DIR}/media_inspector.py`;
const PREBAKED_CLI = '/opt/blender-builder/mcp_cli.py';
const PREBAKED_INSPECTOR = '/opt/blender-builder/media_inspector.py';
const EXPORT_DIR = '/tmp/exports';
const WORKSPACE_DIR = '/workspace';

const LAZY_APT_PACKAGES: Record<string, string> = {
  ffmpeg: 'ffmpeg',
  ffprobe: 'ffmpeg',
  convert: 'imagemagick',
  magick: 'imagemagick',
  gimp: 'gimp',
  inkscape: 'inkscape',
  mpv: 'mpv',
  feh: 'feh',
  sox: 'sox',
  'rsvg-convert': 'librsvg2-bin',
  blender: 'blender xdotool libgl1-mesa-dri',
};

function getSandboxTimeoutMs(): number {
  const parsed = Number(process.env.SANDBOX_TIMEOUT_MS);
  return Number.isFinite(parsed) && parsed >= 60_000 ? parsed : 600_000;
}

function shouldPrewarmBlender(): boolean {
  const raw = process.env.PREWARM_BLENDER?.trim().toLowerCase();
  return raw === '1' || raw === 'true' || raw === 'yes';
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

function shellEscape(arg: string): string {
  return `'${arg.replace(/'/g, `'\\''`)}'`;
}

function classifyFolder(remotePath: string): WorkspaceFileEntry['folder'] {
  if (remotePath.startsWith('/workspace/uploads/')) return 'uploads';
  if (remotePath.startsWith('/workspace/work/')) return 'work';
  if (remotePath.startsWith('/workspace/exports/')) return 'exports';
  return 'other';
}

export class E2bBlenderSandbox implements CreativeSandbox {
  readonly id: string;
  readonly provider = 'e2b' as const;
  readonly streamUrl: string | null;
  private readonly desktop: Sandbox;
  private cliPath: string = REMOTE_CLI;
  private inspectorPath: string = REMOTE_INSPECTOR;
  private workspaceInitialized = false;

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
        ? `Booting pre-baked Creative Studio microVM (${template})...`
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
    await instance.ensureWorkspaceReady(onProgress);

    if (shouldPrewarmBlender()) {
      void instance.ensureBlenderReady().catch(() => {
        // Background pre-warm failure will surface cleanly if Blender is invoked
      });
    }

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
    try {
      await desktop.setTimeout(getSandboxTimeoutMs());
    } catch {
      // ignore if timeout extension fails
    }
    const instance = new E2bBlenderSandbox(desktop, null);
    await instance.resolveHelperPaths();
    return instance;
  }

  private async resolveHelperPaths(): Promise<void> {
    if (await this.desktop.files.exists(PREBAKED_CLI)) {
      this.cliPath = PREBAKED_CLI;
    } else {
      this.cliPath = REMOTE_CLI;
    }
    if (await this.desktop.files.exists(PREBAKED_INSPECTOR)) {
      this.inspectorPath = PREBAKED_INSPECTOR;
    } else {
      this.inspectorPath = REMOTE_INSPECTOR;
    }
  }

  async ensureWorkspaceReady(
    onProgress?: (message: string) => void
  ): Promise<void> {
    if (this.workspaceInitialized) return;

    onProgress?.('Preparing /workspace directories & VM helper scripts...');
    await this.desktop.commands.run(
      'mkdir -p /workspace/uploads /workspace/work /workspace/exports /tmp/exports /tmp/blender-builder || (sudo mkdir -p /workspace/uploads /workspace/work /workspace/exports && sudo chmod -R 777 /workspace)',
      { timeoutMs: 30_000 }
    );

    const localVmDir = path.join(process.cwd(), 'vm');
    const addonCode = fs.readFileSync(
      path.join(localVmDir, 'blender_mcp_addon.py'),
      'utf-8'
    );
    const cliCode = fs.readFileSync(
      path.join(localVmDir, 'mcp_cli.py'),
      'utf-8'
    );
    const inspectorCode = fs.readFileSync(
      path.join(localVmDir, 'media_inspector.py'),
      'utf-8'
    );
    const extractorCode = fs.readFileSync(
      path.join(localVmDir, 'image_extractor.py'),
      'utf-8'
    );

    await this.desktop.files.write([
      { path: REMOTE_ADDON, data: addonCode },
      { path: REMOTE_CLI, data: cliCode },
      { path: REMOTE_INSPECTOR, data: inspectorCode },
      { path: `${REMOTE_DIR}/image_extractor.py`, data: extractorCode },
    ]);

    this.cliPath = REMOTE_CLI;
    this.inspectorPath = REMOTE_INSPECTOR;
    this.workspaceInitialized = true;
  }

  private async checkCommand(cmd: string): Promise<boolean> {
    try {
      const res = await this.desktop.commands.run(cmd);
      return res.exitCode === 0;
    } catch {
      return false;
    }
  }

  async isBlenderRunning(): Promise<boolean> {
    try {
      const cli = (await this.desktop.files.exists(this.cliPath))
        ? this.cliPath
        : PREBAKED_CLI;
      if (!(await this.desktop.files.exists(cli))) {
        return false;
      }
      const payloadB64 = Buffer.from(
        JSON.stringify({ command: 'ping', params: {} }),
        'utf-8'
      ).toString('base64');
      const res = await this.desktop.commands.run(
        `python3 ${cli} ${payloadB64}`,
        { timeoutMs: 5_000 }
      );
      const lastLine = res.stdout.trim().split('\n').pop() || '';
      const parsed = JSON.parse(lastLine) as { status?: string; result?: { ok?: boolean } };
      return parsed.status === 'ok' && Boolean(parsed.result?.ok);
    } catch {
      return false;
    }
  }

  async ensureToolInstalled(
    binary: string,
    onProgress?: (message: string) => void
  ): Promise<void> {
    const clean = binary.trim().toLowerCase();
    if (await this.checkCommand(`command -v ${shellEscape(clean)}`)) {
      return;
    }
    const pkg = LAZY_APT_PACKAGES[clean];
    if (!pkg) {
      return;
    }
    onProgress?.(
      `Lazily installing ${clean} inside VM (pre-bake via \`npm run vm:build-e2b\` for instant startups)...`
    );
    await this.desktop.commands.run(
      `sudo apt-get update -qq && sudo DEBIAN_FRONTEND=noninteractive apt-get install -y -qq ${pkg}`,
      { timeoutMs: 0, requestTimeoutMs: 300_000 }
    );
  }

  async ensureBlenderReady(
    onProgress?: (message: string) => void
  ): Promise<void> {
    await this.ensureWorkspaceReady(onProgress);

    if (await this.isBlenderRunning()) {
      return;
    }

    await this.ensureToolInstalled('blender', onProgress);

    onProgress?.('Launching Blender GUI on virtual desktop...');
    const display = this.desktop.display || ':0';
    await this.desktop.commands.run(
      `DISPLAY=${display} LIBGL_ALWAYS_SOFTWARE=1 blender --window-geometry 0 0 1280 720 --no-window-focus --python ${REMOTE_ADDON} >/tmp/blender.log 2>&1`,
      { background: true }
    );

    const deadline = Date.now() + 30_000;
    while (Date.now() < deadline) {
      if (await this.isBlenderRunning()) {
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

  async execCommand(
    command: string,
    opts?: { cwd?: string; timeoutMs?: number }
  ): Promise<CommandExecResult> {
    await this.ensureWorkspaceReady();
    const cwd = opts?.cwd ? normalizeWorkspacePath(opts.cwd) : WORKSPACE_DIR;
    const timeoutMs = opts?.timeoutMs ?? 120_000;
    const display = this.desktop.display || ':0';
    const wrapped = `cd ${shellEscape(cwd)} && DISPLAY=${shellEscape(display)} LIBGL_ALWAYS_SOFTWARE=1 bash -lc ${shellEscape(command)}`;

    try {
      const res = await this.desktop.commands.run(wrapped, {
        timeoutMs: Math.min(Math.max(timeoutMs, 5_000), 300_000),
        requestTimeoutMs: 300_000,
      });
      return {
        exitCode: res.exitCode ?? 0,
        stdout: (res.stdout || '').slice(-32_000),
        stderr: (res.stderr || '').slice(-16_000),
      };
    } catch (err) {
      if (err instanceof CommandExitError) {
        return {
          exitCode: err.exitCode,
          stdout: (err.stdout || '').slice(-32_000),
          stderr: (err.stderr || '').slice(-16_000),
        };
      }
      throw err;
    }
  }

  async listWorkspaceFiles(): Promise<WorkspaceFileEntry[]> {
    await this.ensureWorkspaceReady();
    const pyScript = [
      'import json, os',
      'root = "/workspace"',
      'out = []',
      'for dp, _, fns in os.walk(root):',
      '    for fn in fns:',
      '        if fn.startswith("."): continue',
      '        fp = os.path.join(dp, fn)',
      '        if os.path.isfile(fp):',
      '            st = os.stat(fp)',
      '            out.append({"path": fp, "name": fn, "sizeBytes": st.st_size, "updatedAt": int(st.st_mtime * 1000)})',
      'out.sort(key=lambda x: x["updatedAt"], reverse=True)',
      'print(json.dumps(out))',
    ].join('\n');

    const res = await this.desktop.commands.run(
      `python3 -c ${shellEscape(pyScript)}`,
      { timeoutMs: 15_000 }
    );
    const raw = JSON.parse(res.stdout.trim() || '[]') as Array<{
      path: string;
      name: string;
      sizeBytes: number;
      updatedAt: number;
    }>;

    return raw.map((item) => ({
      path: item.path,
      name: item.name,
      folder: classifyFolder(item.path),
      sizeBytes: item.sizeBytes,
      mimeType: guessMimeType(item.path),
      kind: classifyMediaKind(item.path),
      updatedAt: item.updatedAt,
    }));
  }

  async readWorkspaceFile(remotePath: string): Promise<Uint8Array> {
    const safePath = normalizeWorkspacePath(remotePath);
    const exists = await this.desktop.files.exists(safePath);
    if (!exists) {
      throw new Error(`File not found in VM: ${safePath}`);
    }
    return await this.desktop.files.read(safePath, { format: 'bytes' });
  }

  async writeWorkspaceFile(
    remotePath: string,
    data: Uint8Array | string
  ): Promise<WorkspaceFileEntry> {
    await this.ensureWorkspaceReady();
    const safePath = normalizeWorkspacePath(remotePath);
    const dir = path.posix.dirname(safePath);
    await this.desktop.files.makeDir(dir);

    if (typeof data === 'string') {
      await this.desktop.files.write(safePath, data);
      const sizeBytes = Buffer.byteLength(data, 'utf-8');
      return {
        path: safePath,
        name: path.posix.basename(safePath),
        folder: classifyFolder(safePath),
        sizeBytes,
        mimeType: guessMimeType(safePath),
        kind: classifyMediaKind(safePath),
        updatedAt: Date.now(),
      };
    }

    const buf = Buffer.from(data);
    const arrayBuffer = buf.buffer.slice(
      buf.byteOffset,
      buf.byteOffset + buf.byteLength
    );
    await this.desktop.files.write(safePath, arrayBuffer);
    return {
      path: safePath,
      name: path.posix.basename(safePath),
      folder: classifyFolder(safePath),
      sizeBytes: buf.byteLength,
      mimeType: guessMimeType(safePath),
      kind: classifyMediaKind(safePath),
      updatedAt: Date.now(),
    };
  }

  async inspectMedia(remotePath: string): Promise<MediaInspectionResult> {
    await this.ensureWorkspaceReady();
    const safePath = normalizeWorkspacePath(remotePath);
    const kind = classifyMediaKind(safePath);
    if (kind === 'video' || kind === 'audio') {
      await this.ensureToolInstalled('ffmpeg');
    }

    let stdout = '';
    let stderr = '';
    try {
      const res = await this.desktop.commands.run(
        `python3 ${shellEscape(this.inspectorPath)} ${shellEscape(safePath)}`,
        { timeoutMs: 60_000 }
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

    const lastLine = stdout.trim().split('\n').pop() || '';
    if (!lastLine) {
      throw new Error(`Media inspection returned empty output. Stderr: ${stderr}`);
    }
    const parsed = JSON.parse(lastLine) as {
      status: 'ok' | 'error';
      result?: MediaInspectionResult;
      error?: string;
    };
    if (parsed.status !== 'ok' || !parsed.result) {
      throw new Error(parsed.error || `Failed to inspect media: ${safePath}`);
    }
    return parsed.result;
  }

  async openDesktopApp(
    app: DesktopAppName,
    targetFile?: string,
    onProgress?: (message: string) => void
  ): Promise<string> {
    await this.ensureWorkspaceReady(onProgress);
    if (app === 'blender') {
      await this.ensureBlenderReady(onProgress);
      return 'Blender 4.2 GUI & MCP bridge is running on virtual desktop.';
    }

    await this.ensureToolInstalled(app, onProgress);
    const safeTarget = targetFile ? normalizeWorkspacePath(targetFile) : '';
    const display = this.desktop.display || ':0';
    const targetArg = safeTarget ? ` ${shellEscape(safeTarget)}` : '';
    const cmdMap: Record<Exclude<DesktopAppName, 'blender'>, string> = {
      gimp: `gimp --no-splash${targetArg}`,
      inkscape: `inkscape${targetArg}`,
      mpv: `mpv --loop=inf --geometry=960x540+160+90${targetArg}`,
      feh: `feh --scale-down --geometry 960x540+160+90${targetArg}`,
    };

    await this.desktop.commands.run(
      `DISPLAY=${shellEscape(display)} LIBGL_ALWAYS_SOFTWARE=1 ${cmdMap[app]} >/tmp/${app}.log 2>&1`,
      { background: true }
    );
    return `Launched ${app}${safeTarget ? ` with ${safeTarget}` : ''} on virtual desktop.`;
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
    if (command !== 'ping') {
      await this.ensureBlenderReady();
    }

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
