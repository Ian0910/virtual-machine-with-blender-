export type VMProviderType = 'e2b' | 'docker';

export type MediaKind = 'image' | 'video' | 'audio' | '3d' | 'code' | 'other';

export type DesktopAppName = 'blender' | 'gimp' | 'inkscape' | 'mpv' | 'feh';

export type MouseActionType =
  | 'left_click'
  | 'right_click'
  | 'middle_click'
  | 'double_click'
  | 'move'
  | 'drag'
  | 'scroll';

export interface MouseActionParams {
  action: MouseActionType;
  x: number;
  y: number;
  endX?: number;
  endY?: number;
  deltaY?: number;
}

export interface KeyboardActionParams {
  mode: 'press' | 'type';
  value: string;
}

export interface BlenderViewportScreenshotResult {
  filepath: string;
  width: number;
  height: number;
  view_angle: string;
  image_base64: string;
}

export interface BlenderExportResult {
  glb_path: string;
  glb_size_bytes: number;
  blend_path: string;
  blend_size_bytes: number;
  exported_objects: string[];
}

export interface BlenderAnimationResult {
  output_path: string;
  size_bytes: number;
  width: number;
  height: number;
  fps: number;
  frames: number;
  mode: string;
  transparent_bg: boolean;
}

export interface WorkspaceFileEntry {
  path: string;
  name: string;
  folder: 'uploads' | 'work' | 'exports' | 'other';
  sizeBytes: number;
  mimeType: string;
  kind: MediaKind;
  updatedAt: number;
}

export interface CommandExecResult {
  exitCode: number;
  stdout: string;
  stderr: string;
}

export interface MediaInspectionResult {
  path: string;
  kind: MediaKind;
  mimeType: string;
  sizeBytes: number;
  metadata: Record<string, unknown>;
  previewImageBase64?: string;
  previewLabel?: string;
}

export interface CreativeSandbox {
  readonly id: string;
  readonly provider: VMProviderType;
  readonly streamUrl: string | null;
  ensureWorkspaceReady(onProgress?: (message: string) => void): Promise<void>;
  ensureBlenderReady(onProgress?: (message: string) => void): Promise<void>;
  isBlenderRunning(): Promise<boolean>;
  ensureToolInstalled(
    binary: string,
    onProgress?: (message: string) => void
  ): Promise<void>;
  execCommand(
    command: string,
    opts?: { cwd?: string; timeoutMs?: number }
  ): Promise<CommandExecResult>;
  listWorkspaceFiles(): Promise<WorkspaceFileEntry[]>;
  readWorkspaceFile(remotePath: string): Promise<Uint8Array>;
  writeWorkspaceFile(
    remotePath: string,
    data: Uint8Array | string
  ): Promise<WorkspaceFileEntry>;
  inspectMedia(remotePath: string): Promise<MediaInspectionResult>;
  openDesktopApp(
    app: DesktopAppName,
    targetFile?: string,
    onProgress?: (message: string) => void
  ): Promise<string>;
  desktopScreenshot(): Promise<Buffer>;
  mouseAction(params: MouseActionParams): Promise<string>;
  keyboardAction(params: KeyboardActionParams): Promise<string>;
  callBlenderMcp<T = unknown>(
    command: string,
    params?: Record<string, unknown>
  ): Promise<T>;
  readExportedFile(format: 'glb' | 'blend'): Promise<Uint8Array>;
  kill(): Promise<void>;
}

/** Backwards-compatible alias for CreativeSandbox */
export type BlenderSandbox = CreativeSandbox;

export function classifyMediaKind(filepath: string): MediaKind {
  const ext = filepath.slice(filepath.lastIndexOf('.')).toLowerCase();
  if (
    ['.png', '.jpg', '.jpeg', '.webp', '.bmp', '.gif', '.tif', '.tiff', '.svg'].includes(
      ext
    )
  ) {
    return 'image';
  }
  if (['.mp4', '.mov', '.webm', '.mkv', '.avi', '.m4v'].includes(ext)) {
    return 'video';
  }
  if (['.mp3', '.wav', '.aac', '.ogg', '.flac', '.m4a'].includes(ext)) {
    return 'audio';
  }
  if (['.glb', '.gltf', '.obj', '.stl', '.ply', '.fbx', '.blend'].includes(ext)) {
    return '3d';
  }
  if (
    ['.py', '.sh', '.json', '.txt', '.md', '.csv', '.yaml', '.yml', '.xml', '.html', '.css'].includes(
      ext
    )
  ) {
    return 'code';
  }
  return 'other';
}

export function guessMimeType(filepath: string): string {
  const ext = filepath.slice(filepath.lastIndexOf('.')).toLowerCase();
  const map: Record<string, string> = {
    '.png': 'image/png',
    '.jpg': 'image/jpeg',
    '.jpeg': 'image/jpeg',
    '.webp': 'image/webp',
    '.gif': 'image/gif',
    '.bmp': 'image/bmp',
    '.svg': 'image/svg+xml',
    '.mp4': 'video/mp4',
    '.webm': 'video/webm',
    '.mov': 'video/quicktime',
    '.mkv': 'video/x-matroska',
    '.avi': 'video/x-msvideo',
    '.mp3': 'audio/mpeg',
    '.wav': 'audio/wav',
    '.ogg': 'audio/ogg',
    '.aac': 'audio/aac',
    '.flac': 'audio/flac',
    '.glb': 'model/gltf-binary',
    '.gltf': 'model/gltf+json',
    '.blend': 'application/x-blender',
    '.obj': 'text/plain',
    '.stl': 'model/stl',
    '.json': 'application/json',
    '.txt': 'text/plain; charset=utf-8',
    '.md': 'text/markdown; charset=utf-8',
    '.py': 'text/x-python; charset=utf-8',
    '.sh': 'text/x-shellscript; charset=utf-8',
  };
  return map[ext] || 'application/octet-stream';
}

export function normalizeWorkspacePath(rawPath: string): string {
  const trimmed = rawPath.trim();
  if (!trimmed) {
    throw new Error('Workspace path cannot be empty.');
  }
  const normalized = trimmed.startsWith('/')
    ? trimmed.replace(/\/+/g, '/')
    : `/workspace/${trimmed.replace(/^\.?\//, '').replace(/\/+/g, '/')}`;

  const parts = normalized.split('/');
  const resolved: string[] = [];
  for (const part of parts) {
    if (!part || part === '.') continue;
    if (part === '..') {
      resolved.pop();
    } else {
      resolved.push(part);
    }
  }
  const finalPath = '/' + resolved.join('/');
  if (
    finalPath !== '/workspace' &&
    !finalPath.startsWith('/workspace/') &&
    finalPath !== '/tmp' &&
    !finalPath.startsWith('/tmp/')
  ) {
    throw new Error(
      `Path "${rawPath}" is outside allowed /workspace or /tmp directories.`
    );
  }
  return finalPath;
}
