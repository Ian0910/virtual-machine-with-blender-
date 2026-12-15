'use client';

import React, { useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  Box,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Code2,
  Cpu,
  Download,
  Eye,
  Image as ImageIcon,
  ImagePlus,
  Loader2,
  Monitor,
  MousePointer,
  Play,
  Power,
  Send,
  Sparkles,
  Square,
  Terminal,
  X,
} from 'lucide-react';
import type {
  AgentStreamEvent,
  ConversationHistoryTurn,
  ReferenceImageInput,
} from '@/lib/agent/events';
import { GlbViewer } from './GlbViewer';

interface EnvStatus {
  ready: boolean;
  vmProvider: 'e2b' | 'docker';
  modelId: string;
  hasAiGatewayKey: boolean;
  hasE2bKey: boolean;
  hasCustomTemplate: boolean;
  dockerWorkerUrl: string;
}

interface ToolLogItem {
  toolCallId: string;
  step: number;
  toolName: string;
  args: Record<string, unknown>;
  summary?: string;
  isError?: boolean;
  status: 'running' | 'done';
}

interface ScreenshotItem {
  id: string;
  step: number;
  source: 'viewport' | 'desktop' | 'reference';
  label: string;
  dataUrl: string;
}

interface ChatItem {
  id: string;
  role: 'user' | 'assistant';
  text: string;
  userImages?: string[];
  tools: ToolLogItem[];
  screenshots: ScreenshotItem[];
  isStreaming?: boolean;
  error?: string;
}

interface PendingImage extends ReferenceImageInput {
  id: string;
  dataUrl: string;
}

interface ExportMetadata {
  glbSizeBytes: number;
  blendSizeBytes: number;
  exportedObjects: string[];
  timestamp: number;
}

const STARTER_PROMPTS = [
  {
    title: 'Stylized Island Lighthouse',
    prompt:
      'Build a stylized low-poly lighthouse standing on a jagged rocky island base with red-and-white tower stripes, wrap-around balcony railing, and a warm glowing lantern dome.',
  },
  {
    title: 'Cyberpunk Ramen Stall',
    prompt:
      'Create an isometric cyberpunk street ramen stall with a wooden counter, 3 bar stools, striped fabric awning, hanging lanterns, bowls on the counter, and a glowing neon roof sign.',
  },
  {
    title: 'Ergonomic Studio Chair',
    prompt:
      'Model a modern ergonomic office chair sitting at Z=0 with a 5-star chrome caster base, pneumatic cylinder, contoured cushion, curved mesh backrest, and adjustable armrests.',
  },
  {
    title: 'Retro Companion Robot',
    prompt:
      'Build a cute retro boxy companion robot with beveled metallic body, dark glass visor face with glowing cyan eyes, top spring antenna, articulated arms, and tank-tread feet.',
  },
];

function formatBytes(bytes: number): string {
  if (!bytes) return '0 B';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export function BuilderStudio() {
  const [envStatus, setEnvStatus] = useState<EnvStatus | null>(null);
  const [sandboxId, setSandboxId] = useState<string | null>(null);
  const [streamUrl, setStreamUrl] = useState<string | null>(null);
  const [vmProvider, setVmProvider] = useState<'e2b' | 'docker'>('e2b');
  const [vmBooting, setVmBooting] = useState(false);
  const [vmInteractive, setVmInteractive] = useState(false);

  const [activeTab, setActiveTab] = useState<'vm' | 'preview' | 'gallery'>('vm');
  const [buildMode, setBuildMode] = useState<'standard' | 'complex'>('complex');
  const [promptInput, setPromptInput] = useState('');
  const [pendingImages, setPendingImages] = useState<PendingImage[]>([]);
  const [isDraggingOver, setIsDraggingOver] = useState(false);
  const [isBuilding, setIsBuilding] = useState(false);
  const [statusBanner, setStatusBanner] = useState<string | null>(null);

  const [chatItems, setChatItems] = useState<ChatItem[]>([]);
  const [allScreenshots, setAllScreenshots] = useState<ScreenshotItem[]>([]);
  const [exportInfo, setExportInfo] = useState<ExportMetadata | null>(null);
  const [cachedLatest, setCachedLatest] = useState<{
    glbSizeBytes: number;
    blendSizeBytes: number;
    updatedAt: number;
  } | null>(null);
  const [localGlbUrl, setLocalGlbUrl] = useState<string | null>(null);
  const [expandedTools, setExpandedTools] = useState<Record<string, boolean>>({});

  const abortRef = useRef<AbortController | null>(null);
  const chatEndRef = useRef<HTMLDivElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const glbInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (typeof window !== 'undefined') {
      const tab = new URLSearchParams(window.location.search).get('tab');
      if (tab === 'preview' || tab === 'gallery' || tab === 'vm') {
        setActiveTab(tab);
      }
    }
    fetch('/api/config')
      .then((r) => r.json())
      .then((data: EnvStatus) => {
        setEnvStatus(data);
        setVmProvider(data.vmProvider);
      })
      .catch(() => {
        // ignore
      });
    fetch('/api/latest-export?format=info')
      .then((r) => r.json())
      .then(
        (data: {
          available?: boolean;
          glbSizeBytes?: number;
          blendSizeBytes?: number;
          updatedAt?: number;
        }) => {
          if (data.available && data.glbSizeBytes) {
            setCachedLatest({
              glbSizeBytes: data.glbSizeBytes,
              blendSizeBytes: data.blendSizeBytes || 0,
              updatedAt: data.updatedAt || Date.now(),
            });
          }
        }
      )
      .catch(() => {
        // ignore
      });
  }, []);

  useEffect(() => {
    chatEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [chatItems, statusBanner]);

  async function handleStartVm() {
    if (vmBooting || isBuilding) return;
    setVmBooting(true);
    setStatusBanner('Booting isolated Linux VM with Blender GUI & MCP bridge...');
    try {
      const res = await fetch('/api/sandbox', { method: 'POST' });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || 'Failed to start VM');
      }
      setSandboxId(data.sandboxId);
      if (data.streamUrl) setStreamUrl(data.streamUrl);
      if (data.provider) setVmProvider(data.provider);
      setActiveTab('vm');
      setStatusBanner(null);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setStatusBanner(`VM error: ${msg}`);
    } finally {
      setVmBooting(false);
    }
  }

  async function handleKillVm() {
    if (!sandboxId || isBuilding) return;
    const idToKill = sandboxId;
    setSandboxId(null);
    setStreamUrl(null);
    setExportInfo(null);
    setStatusBanner('Terminating virtual machine session...');
    try {
      await fetch('/api/sandbox', {
        method: 'DELETE',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ sandboxId: idToKill }),
      });
    } finally {
      setStatusBanner(null);
    }
  }

  function handleStopGeneration() {
    abortRef.current?.abort();
  }

  async function processImageFiles(files: FileList | File[]) {
    const fileArray = Array.from(files).filter((f) =>
      f.type.startsWith('image/')
    );
    if (fileArray.length === 0) return;

    const remainingSlots = Math.max(0, 4 - pendingImages.length);
    const toProcess = fileArray.slice(0, remainingSlots);

    const processed = await Promise.all(
      toProcess.map(
        (file) =>
          new Promise<PendingImage>((resolve, reject) => {
            const reader = new FileReader();
            reader.onload = () => {
              const img = new window.Image();
              img.onload = () => {
                const maxSide = 1280;
                const scale = Math.min(
                  1,
                  maxSide / Math.max(img.width, img.height)
                );
                const w = Math.max(1, Math.round(img.width * scale));
                const h = Math.max(1, Math.round(img.height * scale));
                const canvas = document.createElement('canvas');
                canvas.width = w;
                canvas.height = h;
                const ctx = canvas.getContext('2d');
                if (!ctx) {
                  reject(new Error('Canvas context unavailable'));
                  return;
                }
                ctx.drawImage(img, 0, 0, w, h);
                const mediaType =
                  file.type === 'image/png' ? 'image/png' : 'image/jpeg';
                const dataUrl = canvas.toDataURL(mediaType, 0.9);
                const base64 = dataUrl.split(',')[1] || '';
                resolve({
                  id: `img-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
                  name: file.name,
                  mediaType,
                  base64,
                  dataUrl,
                });
              };
              img.onerror = () => reject(new Error('Failed to load image'));
              img.src = String(reader.result);
            };
            reader.onerror = () => reject(new Error('Failed to read file'));
            reader.readAsDataURL(file);
          })
      )
    );

    setPendingImages((prev) => [...prev, ...processed].slice(0, 4));
  }

  async function handleSubmitPrompt(customPrompt?: string) {
    const rawText = (customPrompt ?? promptInput).trim();
    const attached = customPrompt ? [] : pendingImages;
    if ((!rawText && attached.length === 0) || isBuilding) return;

    const text =
      rawText ||
      'Build a detailed 3D Blender model matching the attached reference image(s).';

    setPromptInput('');
    if (!customPrompt) {
      setPendingImages([]);
    }
    setIsBuilding(true);
    setStatusBanner('Connecting to Vercel AI Gateway & Blender VM...');

    const history: ConversationHistoryTurn[] = chatItems
      .filter((item) => !item.error && item.text.trim().length > 0)
      .map((item) => ({
        role: item.role,
        content: item.text,
      }));

    const userMsgId = `user-${Date.now()}`;
    const assistantMsgId = `assistant-${Date.now() + 1}`;

    setChatItems((prev) => [
      ...prev,
      {
        id: userMsgId,
        role: 'user',
        text,
        userImages: attached.map((img) => img.dataUrl),
        tools: [],
        screenshots: [],
      },
      {
        id: assistantMsgId,
        role: 'assistant',
        text: '',
        tools: [],
        screenshots: [],
        isStreaming: true,
      },
    ]);

    const controller = new AbortController();
    abortRef.current = controller;

    try {
      const res = await fetch('/api/agent/stream', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          prompt: text,
          images: attached.map(({ base64, mediaType, name }) => ({
            base64,
            mediaType,
            name,
          })),
          mode: buildMode,
          sandboxId,
          history,
        }),
        signal: controller.signal,
      });

      if (!res.body) {
        throw new Error('Empty stream body from /api/agent/stream');
      }

      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buffer = '';

      while (true) {
        const { value, done } = await reader.read();
        if (done) break;

        buffer += decoder.decode(value, { stream: true });
        const lines = buffer.split('\n');
        buffer = lines.pop() ?? '';

        for (const rawLine of lines) {
          const line = rawLine.trim();
          if (!line) continue;
          let event: AgentStreamEvent;
          try {
            event = JSON.parse(line) as AgentStreamEvent;
          } catch {
            continue;
          }
          applyStreamEvent(assistantMsgId, event);
        }
      }

      if (buffer.trim()) {
        try {
          const event = JSON.parse(buffer.trim()) as AgentStreamEvent;
          applyStreamEvent(assistantMsgId, event);
        } catch {
          // ignore
        }
      }
    } catch (err) {
      const msg =
        err instanceof Error && err.name === 'AbortError'
          ? 'Build stopped by user.'
          : err instanceof Error
          ? err.message
          : String(err);

      setChatItems((prev) =>
        prev.map((item) =>
          item.id === assistantMsgId
            ? { ...item, isStreaming: false, error: msg }
            : item
        )
      );
    } finally {
      setIsBuilding(false);
      setStatusBanner(null);
      abortRef.current = null;
      setChatItems((prev) =>
        prev.map((item) =>
          item.id === assistantMsgId ? { ...item, isStreaming: false } : item
        )
      );
    }
  }

  function applyStreamEvent(assistantId: string, event: AgentStreamEvent) {
    switch (event.type) {
      case 'status':
        setStatusBanner(event.message);
        break;

      case 'sandbox_ready':
        setSandboxId(event.sandboxId);
        if (event.streamUrl) setStreamUrl(event.streamUrl);
        setVmProvider(event.provider);
        break;

      case 'text_delta':
        setChatItems((prev) =>
          prev.map((item) =>
            item.id === assistantId
              ? { ...item, text: item.text + event.delta }
              : item
          )
        );
        break;

      case 'tool_start':
        setStatusBanner(`Step ${event.step}: Running ${event.toolName}...`);
        setChatItems((prev) =>
          prev.map((item) =>
            item.id === assistantId
              ? {
                  ...item,
                  tools: [
                    ...item.tools,
                    {
                      toolCallId: event.toolCallId,
                      step: event.step,
                      toolName: event.toolName,
                      args: event.args,
                      status: 'running',
                    },
                  ],
                }
              : item
          )
        );
        break;

      case 'tool_result':
        setChatItems((prev) =>
          prev.map((item) =>
            item.id === assistantId
              ? {
                  ...item,
                  tools: item.tools.map((t) =>
                    t.toolCallId === event.toolCallId
                      ? {
                          ...t,
                          summary: event.summary,
                          isError: event.isError,
                          status: 'done',
                        }
                      : t
                  ),
                }
              : item
          )
        );
        break;

      case 'screenshot': {
        const shot: ScreenshotItem = {
          id: `shot-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
          step: event.step,
          source: event.source,
          label: event.label,
          dataUrl: `data:${event.mediaType || 'image/png'};base64,${event.imageBase64}`,
        };
        setAllScreenshots((prev) => [...prev, shot]);
        setChatItems((prev) =>
          prev.map((item) =>
            item.id === assistantId
              ? { ...item, screenshots: [...item.screenshots, shot] }
              : item
          )
        );
        break;
      }

      case 'export_ready':
        setExportInfo({
          glbSizeBytes: event.glbSizeBytes,
          blendSizeBytes: event.blendSizeBytes,
          exportedObjects: event.exportedObjects,
          timestamp: event.timestamp,
        });
        setActiveTab('preview');
        break;

      case 'error':
        setChatItems((prev) =>
          prev.map((item) =>
            item.id === assistantId
              ? { ...item, error: event.message, isStreaming: false }
              : item
          )
        );
        break;

      case 'done':
        setStatusBanner(null);
        setChatItems((prev) =>
          prev.map((item) =>
            item.id === assistantId
              ? {
                  ...item,
                  text:
                    item.text.trim() ||
                    event.finalText ||
                    'Finished building and exporting 3D model.',
                  isStreaming: false,
                }
              : item
          )
        );
        break;
    }
  }

  function toggleToolExpand(toolCallId: string) {
    setExpandedTools((prev) => ({
      ...prev,
      [toolCallId]: !prev[toolCallId],
    }));
  }

  const latestDesktopOrViewportShot =
    allScreenshots.length > 0 ? allScreenshots[allScreenshots.length - 1] : null;

  const glbInlineUrl =
    localGlbUrl ??
    (sandboxId && exportInfo
      ? `/api/sandbox/${encodeURIComponent(sandboxId)}/download?format=glb&inline=1&t=${exportInfo.timestamp}`
      : cachedLatest
      ? `/api/latest-export?format=glb&inline=1&t=${cachedLatest.updatedAt}`
      : null);

  const glbDownloadHref =
    sandboxId && exportInfo
      ? `/api/sandbox/${encodeURIComponent(sandboxId)}/download?format=glb`
      : cachedLatest
      ? `/api/latest-export?format=glb`
      : undefined;

  const blendDownloadHref =
    sandboxId && exportInfo
      ? `/api/sandbox/${encodeURIComponent(sandboxId)}/download?format=blend`
      : cachedLatest && cachedLatest.blendSizeBytes > 0
      ? `/api/latest-export?format=blend`
      : undefined;

  const activeGlbSize =
    exportInfo?.glbSizeBytes ?? cachedLatest?.glbSizeBytes ?? 0;
  const activeBlendSize =
    exportInfo?.blendSizeBytes ?? cachedLatest?.blendSizeBytes ?? 0;

  return (
    <div className="flex h-screen w-full flex-col overflow-hidden bg-[#090b10] text-slate-100">
      {/* Top Studio Header */}
      <header className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-800/80 bg-[#0d1017] px-5 py-3">
        <div className="flex items-center gap-3">
          <div className="flex h-9 w-9 items-center justify-center rounded-lg bg-gradient-to-br from-orange-500 to-amber-600 shadow-lg shadow-orange-500/20">
            <Box className="h-5 w-5 text-white" />
          </div>
          <div>
            <div className="flex items-center gap-2">
              <h1 className="text-sm font-semibold tracking-tight text-white">
                BlenderBuilder AI
              </h1>
              <span className="rounded-full border border-orange-500/30 bg-orange-500/10 px-2 py-0.5 text-[10px] font-medium text-orange-300">
                Computer Use + MCP
              </span>
            </div>
            <p className="text-[11px] text-slate-400">
              Vercel AI Gateway •{' '}
              <code className="text-slate-300">
                {envStatus?.modelId || 'deepseek/deepseek-v4.1-flash-1214'}
              </code>
            </p>
          </div>
        </div>

        {/* VM Session & Export Controls */}
        <div className="flex flex-wrap items-center gap-2.5">
          {/* VM Status Pill */}
          {sandboxId ? (
            <div className="flex items-center gap-2 rounded-lg border border-emerald-500/30 bg-emerald-500/10 px-3 py-1.5 text-xs text-emerald-300">
              <span className="h-2 w-2 animate-pulse rounded-full bg-emerald-400" />
              <span className="font-medium">
                VM Live ({vmProvider.toUpperCase()}: {sandboxId.slice(0, 10)})
              </span>
              <button
                type="button"
                onClick={handleKillVm}
                disabled={isBuilding}
                title="Terminate VM session"
                className="ml-1 rounded p-0.5 text-emerald-300/70 hover:bg-red-500/20 hover:text-red-300 disabled:opacity-40"
              >
                <Power className="h-3.5 w-3.5" />
              </button>
            </div>
          ) : (
            <button
              type="button"
              onClick={handleStartVm}
              disabled={vmBooting || isBuilding}
              className="flex items-center gap-1.5 rounded-lg border border-slate-700 bg-slate-900 px-3 py-1.5 text-xs font-medium text-slate-200 transition hover:border-slate-600 hover:bg-slate-800 disabled:opacity-50"
            >
              {vmBooting ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin text-orange-400" />
              ) : (
                <Play className="h-3.5 w-3.5 text-emerald-400" />
              )}
              {vmBooting ? 'Booting VM...' : 'Start Blender VM'}
            </button>
          )}

          {/* Export Download Buttons */}
          <a
            href={glbDownloadHref}
            aria-disabled={!glbDownloadHref}
            className={`flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-medium transition ${
              glbDownloadHref
                ? 'bg-orange-500 text-white shadow-md shadow-orange-500/20 hover:bg-orange-400'
                : 'cursor-not-allowed border border-slate-800 bg-slate-900/50 text-slate-500'
            }`}
          >
            <Download className="h-3.5 w-3.5" />
            Download .glb
            {activeGlbSize > 0 ? (
              <span className="rounded bg-black/25 px-1.5 py-0.5 text-[10px]">
                {formatBytes(activeGlbSize)}
              </span>
            ) : null}
          </a>

          <a
            href={blendDownloadHref}
            aria-disabled={!blendDownloadHref}
            className={`flex items-center gap-1.5 rounded-lg border px-3 py-1.5 text-xs font-medium transition ${
              blendDownloadHref
                ? 'border-slate-700 bg-slate-800 text-slate-100 hover:border-slate-500 hover:bg-slate-700'
                : 'cursor-not-allowed border-slate-800/80 bg-slate-900/40 text-slate-500'
            }`}
          >
            <Download className="h-3.5 w-3.5" />
            Download .blend
            {activeBlendSize > 0 ? (
              <span className="rounded bg-slate-950/60 px-1.5 py-0.5 text-[10px] text-slate-300">
                {formatBytes(activeBlendSize)}
              </span>
            ) : null}
          </a>
        </div>
      </header>

      {/* Missing .env Keys Notice */}
      {envStatus && !envStatus.ready && (
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-amber-500/30 bg-amber-500/10 px-5 py-2 text-xs text-amber-200">
          <div className="flex items-center gap-2">
            <AlertTriangle className="h-4 w-4 shrink-0 text-amber-400" />
            <span>
              <strong>Environment setup needed in <code>.env.local</code>:</strong>{' '}
              {!envStatus.hasAiGatewayKey && (
                <span className="mr-2">
                  • <code>AI_GATEWAY_API_KEY</code> is empty
                </span>
              )}
              {envStatus.vmProvider === 'e2b' && !envStatus.hasE2bKey && (
                <span>
                  • <code>E2B_API_KEY</code> is empty (or set{' '}
                  <code>VM_PROVIDER=docker</code>)
                </span>
              )}
            </span>
          </div>
          <span className="text-[11px] text-amber-300/80">
            Restart <code>npm run dev</code> after saving <code>.env.local</code>
          </span>
        </div>
      )}

      {/* Main Split Studio */}
      <div className="flex flex-1 flex-col overflow-y-auto lg:flex-row lg:overflow-hidden">
        {/* Left Column: Prompt Chat & Live Agent Execution Trace */}
        <aside className="flex w-full shrink-0 flex-col border-b border-slate-800/80 bg-[#0c0f16] lg:max-w-[440px] lg:border-b-0 lg:border-r">
          {/* Messages List */}
          <div className="flex-1 space-y-4 overflow-y-auto p-4">
            {chatItems.length === 0 ? (
              <div className="space-y-4 pt-2">
                <div className="rounded-xl border border-slate-800/90 bg-slate-900/40 p-4">
                  <div className="mb-1.5 flex items-center gap-2 text-xs font-semibold text-orange-300">
                    <Sparkles className="h-3.5 w-3.5" />
                    AI Blender Computer-Use Builder
                  </div>
                  <p className="text-xs leading-relaxed text-slate-400">
                    Describe any 3D object or scene.{' '}
                    <code className="text-slate-300">
                      deepseek/deepseek-v4.1-flash-1214
                    </code>{' '}
                    will boot an isolated Linux VM, build & visually verify the
                    mesh inside Blender, and export downloadable{' '}
                    <code className="text-slate-300">.glb</code> and{' '}
                    <code className="text-slate-300">.blend</code> files.
                  </p>
                </div>

                <div className="space-y-2">
                  <div className="text-[11px] font-medium uppercase tracking-wider text-slate-500">
                    Try a Starter Prompt
                  </div>
                  {STARTER_PROMPTS.map((preset) => (
                    <button
                      key={preset.title}
                      type="button"
                      disabled={isBuilding}
                      onClick={() => handleSubmitPrompt(preset.prompt)}
                      className="group w-full rounded-xl border border-slate-800/80 bg-slate-900/40 p-3 text-left transition hover:border-orange-500/40 hover:bg-slate-900/90"
                    >
                      <div className="text-xs font-medium text-slate-200 group-hover:text-orange-300">
                        {preset.title}
                      </div>
                      <div className="mt-1 line-clamp-2 text-[11px] leading-relaxed text-slate-400">
                        {preset.prompt}
                      </div>
                    </button>
                  ))}
                </div>
              </div>
            ) : (
              chatItems.map((msg) => (
                <div
                  key={msg.id}
                  className={`rounded-xl border p-3.5 text-xs ${
                    msg.role === 'user'
                      ? 'border-orange-500/25 bg-orange-500/10 text-slate-100'
                      : 'border-slate-800/90 bg-slate-900/50 text-slate-200'
                  }`}
                >
                  <div className="mb-1.5 flex items-center justify-between text-[11px] font-medium text-slate-400">
                    <span>
                      {msg.role === 'user'
                        ? 'You'
                        : 'BlenderBuilder Agent (DeepSeek V4.1 Flash)'}
                    </span>
                    {msg.isStreaming && (
                      <span className="flex items-center gap-1 text-orange-400">
                        <Loader2 className="h-3 w-3 animate-spin" />
                        Building
                      </span>
                    )}
                  </div>

                  {/* Tool Call Steps */}
                  {msg.tools.length > 0 && (
                    <div className="mb-2.5 space-y-1.5">
                      {msg.tools.map((toolItem) => {
                        const isExpanded = Boolean(
                          expandedTools[toolItem.toolCallId]
                        );
                        const codeArg =
                          typeof toolItem.args.code === 'string'
                            ? toolItem.args.code
                            : null;

                        return (
                          <div
                            key={toolItem.toolCallId}
                            className="overflow-hidden rounded-lg border border-slate-800 bg-slate-950/70"
                          >
                            <button
                              type="button"
                              onClick={() => toggleToolExpand(toolItem.toolCallId)}
                              className="flex w-full items-center justify-between gap-2 px-2.5 py-1.5 text-left text-[11px] hover:bg-slate-900/80"
                            >
                              <div className="flex min-w-0 items-center gap-1.5">
                                {toolItem.status === 'running' ? (
                                  <Loader2 className="h-3 w-3 shrink-0 animate-spin text-orange-400" />
                                ) : toolItem.isError ? (
                                  <AlertTriangle className="h-3 w-3 shrink-0 text-red-400" />
                                ) : (
                                  <CheckCircle2 className="h-3 w-3 shrink-0 text-emerald-400" />
                                )}
                                <span className="font-mono text-slate-300">
                                  {toolItem.toolName}
                                </span>
                                {toolItem.summary && (
                                  <span className="truncate text-slate-500">
                                    — {toolItem.summary}
                                  </span>
                                )}
                              </div>
                              {isExpanded ? (
                                <ChevronDown className="h-3 w-3 shrink-0 text-slate-500" />
                              ) : (
                                <ChevronRight className="h-3 w-3 shrink-0 text-slate-500" />
                              )}
                            </button>

                            {isExpanded && (
                              <div className="border-t border-slate-800/80 bg-[#07090e] p-2.5 font-mono text-[10px] text-slate-300">
                                {codeArg ? (
                                  <pre className="max-h-52 overflow-auto whitespace-pre-wrap text-emerald-300/90">
                                    {codeArg}
                                  </pre>
                                ) : (
                                  <pre className="max-h-40 overflow-auto whitespace-pre-wrap text-slate-400">
                                    {JSON.stringify(toolItem.args, null, 2)}
                                  </pre>
                                )}
                              </div>
                            )}
                          </div>
                        );
                      })}
                    </div>
                  )}

                  {/* Inline Verification Thumbnails */}
                  {msg.screenshots.length > 0 && (
                    <div className="mb-2.5 grid grid-cols-2 gap-1.5">
                      {msg.screenshots.map((shot) => (
                        <button
                          key={shot.id}
                          type="button"
                          onClick={() => setActiveTab('gallery')}
                          className="group relative overflow-hidden rounded-lg border border-slate-800 bg-black"
                        >
                          <img
                            src={shot.dataUrl}
                            alt={shot.label}
                            className="h-24 w-full object-cover transition group-hover:scale-105"
                          />
                          <span className="absolute bottom-1 left-1 rounded bg-black/75 px-1.5 py-0.5 text-[9px] text-slate-200">
                            {shot.label}
                          </span>
                        </button>
                      ))}
                    </div>
                  )}

                  {/* User Reference Images */}
                  {msg.userImages && msg.userImages.length > 0 && (
                    <div className="mb-2 flex flex-wrap gap-1.5">
                      {msg.userImages.map((dataUrl, idx) => (
                        <img
                          key={idx}
                          src={dataUrl}
                          alt={`Reference ${idx + 1}`}
                          className="h-20 w-20 rounded-lg border border-orange-500/30 object-cover"
                        />
                      ))}
                    </div>
                  )}

                  {/* Assistant / User Text */}
                  {msg.text && (
                    <div className="whitespace-pre-wrap leading-relaxed text-slate-200">
                      {msg.text}
                    </div>
                  )}

                  {msg.error && (
                    <div className="mt-2 rounded-lg border border-red-500/30 bg-red-500/10 px-2.5 py-2 text-[11px] text-red-300">
                      {msg.error}
                    </div>
                  )}
                </div>
              ))
            )}

            {statusBanner && (
              <div className="flex items-center gap-2 rounded-lg border border-slate-800 bg-slate-900/70 px-3 py-2 text-[11px] text-slate-300">
                <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin text-orange-400" />
                <span className="truncate">{statusBanner}</span>
              </div>
            )}

            <div ref={chatEndRef} />
          </div>

          {/* Prompt Composer */}
          <form
            onSubmit={(e) => {
              e.preventDefault();
              handleSubmitPrompt();
            }}
            onDragOver={(e) => {
              e.preventDefault();
              setIsDraggingOver(true);
            }}
            onDragLeave={() => setIsDraggingOver(false)}
            onDrop={(e) => {
              e.preventDefault();
              setIsDraggingOver(false);
              if (e.dataTransfer.files?.length) {
                void processImageFiles(e.dataTransfer.files);
              }
            }}
            className={`border-t border-slate-800/80 bg-[#0a0d13] p-3.5 transition ${
              isDraggingOver ? 'ring-2 ring-inset ring-orange-500/60' : ''
            }`}
          >
            <input
              ref={fileInputRef}
              type="file"
              accept="image/*"
              multiple
              className="hidden"
              onChange={(e) => {
                if (e.target.files?.length) {
                  void processImageFiles(e.target.files);
                  e.target.value = '';
                }
              }}
            />

            {/* Mode Switcher */}
            <div className="mb-2 flex items-center justify-between gap-2">
              <div className="inline-flex rounded-lg border border-slate-800 bg-slate-900/90 p-0.5 text-[11px]">
                <button
                  type="button"
                  disabled={isBuilding}
                  onClick={() => setBuildMode('standard')}
                  className={`rounded-md px-2.5 py-1 font-medium transition ${
                    buildMode === 'standard'
                      ? 'bg-slate-800 text-slate-100'
                      : 'text-slate-400 hover:text-slate-200'
                  }`}
                >
                  Standard
                </button>
                <button
                  type="button"
                  disabled={isBuilding}
                  onClick={() => setBuildMode('complex')}
                  className={`flex items-center gap-1 rounded-md px-2.5 py-1 font-medium transition ${
                    buildMode === 'complex'
                      ? 'bg-orange-500/20 text-orange-300'
                      : 'text-slate-400 hover:text-slate-200'
                  }`}
                >
                  <Sparkles className="h-3 w-3" />
                  Complex Mode (30 steps)
                </button>
              </div>
              {buildMode === 'complex' && (
                <span className="text-[10px] text-orange-300/80">
                  GPT-6.3-Astra Plan/QA + DeepSeek Build
                </span>
              )}
            </div>

            {/* Attached Reference Image Previews */}
            {pendingImages.length > 0 && (
              <div className="mb-2 flex flex-wrap gap-2">
                {pendingImages.map((img) => (
                  <div
                    key={img.id}
                    className="group relative h-14 w-14 overflow-hidden rounded-lg border border-slate-700 bg-slate-900"
                  >
                    <img
                      src={img.dataUrl}
                      alt={img.name || 'Reference'}
                      className="h-full w-full object-cover"
                    />
                    <button
                      type="button"
                      onClick={() =>
                        setPendingImages((prev) =>
                          prev.filter((p) => p.id !== img.id)
                        )
                      }
                      title="Remove image"
                      className="absolute right-0.5 top-0.5 flex h-4 w-4 items-center justify-center rounded-full bg-black/80 text-slate-200 hover:bg-red-500"
                    >
                      <X className="h-2.5 w-2.5" />
                    </button>
                  </div>
                ))}
              </div>
            )}

            <div className="relative">
              <textarea
                rows={3}
                value={promptInput}
                onChange={(e) => setPromptInput(e.target.value)}
                onPaste={(e) => {
                  const items = e.clipboardData?.files;
                  if (items && items.length > 0) {
                    const hasImage = Array.from(items).some((f) =>
                      f.type.startsWith('image/')
                    );
                    if (hasImage) {
                      e.preventDefault();
                      void processImageFiles(items);
                    }
                  }
                }}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && !e.shiftKey) {
                    e.preventDefault();
                    handleSubmitPrompt();
                  }
                }}
                placeholder={
                  sandboxId
                    ? 'Describe a new model, paste/drop a reference image, or refine...'
                    : 'Describe the 3D model (or paste/upload a reference image)...'
                }
                disabled={isBuilding}
                className="w-full resize-none rounded-xl border border-slate-800 bg-slate-900/80 px-3.5 py-2.5 pr-20 text-xs text-slate-100 placeholder-slate-500 focus:border-orange-500/60 focus:outline-none disabled:opacity-60"
              />

              <div className="absolute bottom-3 right-2.5 flex items-center gap-1.5">
                <button
                  type="button"
                  disabled={isBuilding || pendingImages.length >= 4}
                  onClick={() => fileInputRef.current?.click()}
                  title="Attach reference image (up to 4)"
                  className="flex h-8 w-8 items-center justify-center rounded-lg border border-slate-700 bg-slate-800/90 text-slate-300 transition hover:border-orange-500/50 hover:text-orange-300 disabled:cursor-not-allowed disabled:opacity-40"
                >
                  <ImagePlus className="h-3.5 w-3.5" />
                </button>

                {isBuilding ? (
                  <button
                    type="button"
                    onClick={handleStopGeneration}
                    title="Stop generation"
                    className="flex h-8 w-8 items-center justify-center rounded-lg bg-red-500/20 text-red-300 transition hover:bg-red-500/30"
                  >
                    <Square className="h-3.5 w-3.5 fill-current" />
                  </button>
                ) : (
                  <button
                    type="submit"
                    disabled={!promptInput.trim() && pendingImages.length === 0}
                    title="Build in Blender VM"
                    className="flex h-8 w-8 items-center justify-center rounded-lg bg-orange-500 text-white transition hover:bg-orange-400 disabled:cursor-not-allowed disabled:bg-slate-800 disabled:text-slate-600"
                  >
                    <Send className="h-3.5 w-3.5" />
                  </button>
                )}
              </div>
            </div>
            <div className="mt-1.5 flex items-center justify-between text-[10px] text-slate-500">
              <span>Enter to send • Paste/drop up to 4 images</span>
              <span>Outputs .glb + .blend</span>
            </div>
          </form>
        </aside>

        {/* Right Column: Live Virtual Machine & 3D Model Preview Stage */}
        <main className="flex min-h-[480px] flex-1 flex-col overflow-hidden bg-[#080a0f]">
          {/* Stage Tabs */}
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-800/80 bg-[#0c0f16] px-5 py-2">
            <div className="flex flex-wrap items-center gap-1.5">
              <button
                type="button"
                onClick={() => setActiveTab('vm')}
                className={`flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-medium transition ${
                  activeTab === 'vm'
                    ? 'bg-slate-800 text-white'
                    : 'text-slate-400 hover:bg-slate-900 hover:text-slate-200'
                }`}
              >
                <Monitor className="h-3.5 w-3.5 text-emerald-400" />
                Live Virtual Machine
              </button>

              <button
                type="button"
                onClick={() => setActiveTab('preview')}
                className={`flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-medium transition ${
                  activeTab === 'preview'
                    ? 'bg-slate-800 text-white'
                    : 'text-slate-400 hover:bg-slate-900 hover:text-slate-200'
                }`}
              >
                <Box className="h-3.5 w-3.5 text-orange-400" />
                3D Model Preview (.glb)
                {(exportInfo || cachedLatest || localGlbUrl) && (
                  <span className="h-1.5 w-1.5 rounded-full bg-orange-400" />
                )}
              </button>

              <button
                type="button"
                onClick={() => setActiveTab('gallery')}
                className={`flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-medium transition ${
                  activeTab === 'gallery'
                    ? 'bg-slate-800 text-white'
                    : 'text-slate-400 hover:bg-slate-900 hover:text-slate-200'
                }`}
              >
                <ImageIcon className="h-3.5 w-3.5 text-sky-400" />
                AI Vision Snapshots ({allScreenshots.length})
              </button>
            </div>

            {activeTab === 'vm' && streamUrl && (
              <button
                type="button"
                onClick={() => setVmInteractive((v) => !v)}
                className={`flex items-center gap-1.5 rounded-lg border px-2.5 py-1 text-[11px] font-medium transition ${
                  vmInteractive
                    ? 'border-emerald-500/40 bg-emerald-500/15 text-emerald-300'
                    : 'border-slate-700 bg-slate-900 text-slate-400 hover:text-slate-200'
                }`}
              >
                {vmInteractive ? (
                  <>
                    <MousePointer className="h-3 w-3" />
                    Interactive VM Control ON
                  </>
                ) : (
                  <>
                    <Eye className="h-3 w-3" />
                    View-Only Mode (Click to Take Control)
                  </>
                )}
              </button>
            )}
          </div>

          {/* Stage Content */}
          <div className="flex flex-1 items-center justify-center overflow-hidden p-5">
            {activeTab === 'vm' && (
              <div className="relative flex h-full w-full flex-col overflow-hidden rounded-xl border border-slate-800/90 bg-[#0d1018]">
                {streamUrl ? (
                  <div className="relative h-full w-full">
                    <iframe
                      src={streamUrl}
                      title="Live Blender Virtual Machine Desktop"
                      className="h-full w-full border-0"
                      allow="clipboard-read; clipboard-write"
                    />
                    {!vmInteractive && (
                      <div
                        className="absolute inset-0 cursor-not-allowed bg-transparent"
                        title="View-only protection enabled while AI operates Blender. Toggle 'Interactive VM Control' above to click inside the VM."
                      />
                    )}
                  </div>
                ) : latestDesktopOrViewportShot ? (
                  <div className="flex h-full w-full flex-col items-center justify-center bg-black p-4">
                    <img
                      src={latestDesktopOrViewportShot.dataUrl}
                      alt={latestDesktopOrViewportShot.label}
                      className="max-h-full max-w-full rounded-lg object-contain"
                    />
                    <span className="mt-2 text-xs text-slate-400">
                      Latest VM Snapshot: {latestDesktopOrViewportShot.label}
                    </span>
                  </div>
                ) : (
                  <div className="flex h-full flex-col items-center justify-center px-6 text-center">
                    <div className="mb-4 flex h-14 w-14 items-center justify-center rounded-2xl border border-slate-800 bg-slate-900/90">
                      <Cpu className="h-7 w-7 text-slate-500" />
                    </div>
                    <h2 className="text-sm font-semibold text-slate-200">
                      Isolated Blender Virtual Machine Standby
                    </h2>
                    <p className="mt-1.5 max-w-md text-xs leading-relaxed text-slate-400">
                      Enter a 3D modeling prompt on the left (or click{' '}
                      <strong className="text-slate-200">Start Blender VM</strong>)
                      to spin up a dedicated Linux desktop running Blender 4.x with
                      live Computer Use + MCP socket control.
                    </p>
                    <div className="mt-5 flex flex-wrap items-center justify-center gap-3 text-[11px] text-slate-500">
                      <span className="flex items-center gap-1 rounded-md border border-slate-800/90 bg-slate-900/50 px-2.5 py-1">
                        <Terminal className="h-3 w-3 text-orange-400" />
                        blender-mcp TCP :9876
                      </span>
                      <span className="flex items-center gap-1 rounded-md border border-slate-800/90 bg-slate-900/50 px-2.5 py-1">
                        <MousePointer className="h-3 w-3 text-emerald-400" />
                        X11 Computer Use (1280x720)
                      </span>
                      <span className="flex items-center gap-1 rounded-md border border-slate-800/90 bg-slate-900/50 px-2.5 py-1">
                        <Code2 className="h-3 w-3 text-sky-400" />
                        Spatial & PBR Skills
                      </span>
                    </div>
                  </div>
                )}
              </div>
            )}

            {activeTab === 'preview' && (
              <div className="relative h-full w-full">
                <input
                  ref={glbInputRef}
                  type="file"
                  accept=".glb,.gltf"
                  className="hidden"
                  onChange={(e) => {
                    const file = e.target.files?.[0];
                    if (file) {
                      setLocalGlbUrl(URL.createObjectURL(file));
                      e.target.value = '';
                    }
                  }}
                />
                {glbInlineUrl ? (
                  <GlbViewer
                    src={glbInlineUrl}
                    exportedObjects={exportInfo?.exportedObjects}
                  />
                ) : (
                  <div className="flex h-full w-full flex-col items-center justify-center rounded-xl border border-slate-800/90 bg-[#0d1018] p-6 text-center">
                    <Box className="mb-3 h-10 w-10 text-slate-600" />
                    <div className="text-sm font-medium text-slate-300">
                      No Exported 3D Model Yet
                    </div>
                    <p className="mt-1 max-w-sm text-xs text-slate-500">
                      As soon as the AI finishes building and verifying your scene
                      in Blender, the interactive <code>.glb</code> 3D preview will
                      load here automatically—or open a local <code>.glb</code> file.
                    </p>
                    <button
                      type="button"
                      onClick={() => glbInputRef.current?.click()}
                      className="mt-4 rounded-lg border border-slate-700 bg-slate-900 px-3 py-1.5 text-xs font-medium text-slate-200 hover:border-orange-500/50 hover:text-orange-300"
                    >
                      Open Local .glb File
                    </button>
                  </div>
                )}
              </div>
            )}

            {activeTab === 'gallery' && (
              <div className="h-full w-full overflow-y-auto rounded-xl border border-slate-800/90 bg-[#0d1018] p-4">
                {allScreenshots.length === 0 ? (
                  <div className="flex h-full flex-col items-center justify-center text-center">
                    <ImageIcon className="mb-3 h-10 w-10 text-slate-600" />
                    <div className="text-sm font-medium text-slate-300">
                      No AI Vision Snapshots Yet
                    </div>
                    <p className="mt-1 max-w-sm text-xs text-slate-500">
                      Viewport renders and full Linux VM desktop screenshots
                      captured by DeepSeek during visual self-correction will appear
                      here.
                    </p>
                  </div>
                ) : (
                  <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
                    {allScreenshots.map((shot) => (
                      <div
                        key={shot.id}
                        className="overflow-hidden rounded-xl border border-slate-800 bg-slate-950"
                      >
                        <img
                          src={shot.dataUrl}
                          alt={shot.label}
                          className="aspect-[4/3] w-full bg-black object-contain"
                        />
                        <div className="flex items-center justify-between border-t border-slate-800 px-3 py-2 text-xs">
                          <span className="font-medium text-slate-200">
                            Step {shot.step}: {shot.label}
                          </span>
                          <span
                            className={`rounded px-2 py-0.5 text-[10px] uppercase ${
                              shot.source === 'reference'
                                ? 'bg-purple-500/20 text-purple-300'
                                : 'bg-slate-800 text-slate-400'
                            }`}
                          >
                            {shot.source === 'reference' ? 'Multi-View Sheet' : shot.source}
                          </span>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}
          </div>
        </main>
      </div>
    </div>
  );
}
