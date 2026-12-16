export type VMProviderType = 'e2b' | 'docker';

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

export interface OpenCodeRunParams {
  prompt: string;
  model: string;
  proxyBaseUrl: string;
  proxyToken: string;
  timeoutMs?: number;
}

export interface OpenCodeRunResult {
  exitCode: number;
  output: string;
  stderr: string;
}

export interface BlenderSandbox {
  readonly id: string;
  readonly provider: VMProviderType;
  readonly streamUrl: string | null;
  ensureBlenderReady(onProgress?: (message: string) => void): Promise<void>;
  desktopScreenshot(): Promise<Buffer>;
  mouseAction(params: MouseActionParams): Promise<string>;
  keyboardAction(params: KeyboardActionParams): Promise<string>;
  callBlenderMcp<T = unknown>(
    command: string,
    params?: Record<string, unknown>
  ): Promise<T>;
  runOpenCode(params: OpenCodeRunParams): Promise<OpenCodeRunResult>;
  readExportedFile(format: 'glb' | 'blend'): Promise<Uint8Array>;
  kill(): Promise<void>;
}
