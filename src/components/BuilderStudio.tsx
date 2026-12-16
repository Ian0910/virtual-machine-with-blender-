'use client';

import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  AtSign,
  Box,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Circle,
  ClipboardList,
  Code2,
  Cpu,
  Download,
  Eye,
  Film,
  FolderOpen,
  Image as ImageIcon,
  Layers,
  ListChecks,
  Loader2,
  Monitor,
  MousePointer,
  Music,
  Paperclip,
  Play,
  Plug,
  Power,
  Send,
  Sparkles,
  Square,
  Terminal,
  Wand2,
  X,
  Zap,
} from 'lucide-react';
import type {
  AgentQuestionPayload,
  AgentStreamEvent,
  ConversationHistoryTurn,
  ExportedArtifact,
  ReferenceImageInput,
  TodoStepItem,
} from '@/lib/agent/events';
import type { WorkspaceFileEntry } from '@/lib/sandbox/types';
import type { StudioAgentMode } from '@/lib/skills-loader';
import { MediaPreviewStage } from './MediaPreviewStage';
import { WorkspaceExplorer } from './WorkspaceExplorer';

interface SkillSummary {
  name: string;
  description: string;
  folder: string;
}

interface McpServerSummary {
  name: string;
  transport: 'stdio' | 'http' | 'sse';
  target: string;
  enabled: boolean;
}

interface EnvStatus {
  ready: boolean;
  vmProvider: 'e2b' | 'docker';
  modelId: string;
  plannerQaModelId?: string;
  hasAiGatewayKey: boolean;
  hasE2bKey: boolean;
  hasCustomTemplate: boolean;
  dockerWorkerUrl: string;
  skills?: SkillSummary[];
  mcpServers?: McpServerSummary[];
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
  source: 'viewport' | 'desktop' | 'reference' | 'media';
  label: string;
  dataUrl: string;
}

interface PlanProposalCard {
  summary: string;
  approvedPrompt: string;
  steps: string[];
}

interface ChatItem {
  id: string;
  role: 'user' | 'assistant';
  text: string;
  userImages?: string[];
  userAttachments?: string[];
  tools: ToolLogItem[];
  screenshots: ScreenshotItem[];
  todoSteps?: TodoStepItem[];
  artifacts?: ExportedArtifact[];
  planProposal?: PlanProposalCard;
  question?: AgentQuestionPayload;
  isStreaming?: boolean;
  error?: string;
}

interface PendingAttachment {
  id: string;
  file: File;
  name: string;
  sizeBytes: number;
  kind: 'image' | 'video' | 'audio' | '3d' | 'other';
  previewDataUrl?: string;
  inlineImage?: ReferenceImageInput;
}

interface ExportMetadata {
  glbSizeBytes: number;
  blendSizeBytes: number;
  exportedObjects: string[];
  timestamp: number;
}

const STARTER_PROMPTS = [
  {
    badge: 'Image + AI',
    title: 'Product Poster & Background Composite',
    prompt:
      'Generate a moody cyberpunk Tokyo neon street background, design a crisp vector SVG brand badge, composite them into a 16:9 promotional poster with bold headline typography, inspect it visually, and export as PNG.',
  },
  {
    badge: 'Video Motion',
    title: 'Animated Launch Teaser Reel (MP4)',
    prompt:
      'Create a 6-second 1280x720 animated product teaser video with smooth dark gradient motion graphics, animated title cards, subtle vignette, and upbeat synth chime audio encoded as browser-ready H.264 MP4.',
  },
  {
    badge: '3D Blender',
    title: 'Stylized Retro Companion Robot (.glb)',
    prompt:
      'Build a cute retro boxy companion robot in Blender with a beveled metallic body, dark glass visor face with glowing cyan eyes, top spring antenna, articulated arms, and tank-tread feet. Verify visually and export .glb + .blend.',
  },
  {
    badge: '3D + Video VFX',
    title: '3D Turntable Showcase Video',
    prompt:
      'Model a glowing crystal floating island lighthouse in Blender, render a smooth 4-second 360-degree EEVEE turntable video, add a cinematic title bar overlay with FFmpeg, and export both the MP4 video and 3D .glb model.',
  },
];

function formatBytes(bytes: number): string {
  if (!bytes) return '0 B';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function classifyBrowserFile(file: File): PendingAttachment['kind'] {
  if (file.type.startsWith('image/') || /\.svg$/i.test(file.name)) return 'image';
  if (file.type.startsWith('video/') || /\.(mp4|mov|webm|mkv|avi)$/i.test(file.name)) return 'video';
  if (file.type.startsWith('audio/') || /\.(mp3|wav|ogg|aac|flac)$/i.test(file.name)) return 'audio';
  if (/\.(glb|gltf|blend|obj|stl|fbx)$/i.test(file.name)) return '3d';
  return 'other';
}

async function createInlineImageRef(file: File): Promise<{
  dataUrl: string;
  ref: ReferenceImageInput;
}> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const img = new window.Image();
      img.onload = () => {
        const maxSide = 1280;
        const scale = Math.min(1, maxSide / Math.max(img.width, img.height));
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
        const mediaType = file.type === 'image/png' ? 'image/png' : 'image/jpeg';
        const dataUrl = canvas.toDataURL(mediaType, 0.9);
        const base64 = dataUrl.split(',')[1] || '';
        resolve({
          dataUrl,
          ref: { name: file.name, mediaType, base64 },
        });
      };
      img.onerror = () => reject(new Error('Failed to decode image'));
      img.src = String(reader.result);
    };
    reader.onerror = () => reject(new Error('Failed to read file'));
    reader.readAsDataURL(file);
  });
}

export function BuilderStudio() {
  const [envStatus, setEnvStatus] = useState<EnvStatus | null>(null);
  const [sandboxId, setSandboxId] = useState<string | null>(null);
  const [streamUrl, setStreamUrl] = useState<string | null>(null);
  const [vmProvider, setVmProvider] = useState<'e2b' | 'docker'>('e2b');
  const [vmBooting, setVmBooting] = useState(false);
  const [vmInteractive, setVmInteractive] = useState(false);
  const [showToolsPopover, setShowToolsPopover] = useState(false);

  const [activeTab, setActiveTab] = useState<
    'vm' | 'preview' | 'files' | 'gallery'
  >('vm');
  const [agentMode, setAgentMode] = useState<StudioAgentMode>('deep');
  const [promptInput, setPromptInput] = useState('');
  const [pendingAttachments, setPendingAttachments] = useState<
    PendingAttachment[]
  >([]);
  const [isDraggingOver, setIsDraggingOver] = useState(false);
  const [isUploadingFiles, setIsUploadingFiles] = useState(false);
  const [isBuilding, setIsBuilding] = useState(false);
  const [statusBanner, setStatusBanner] = useState<string | null>(null);

  const [chatItems, setChatItems] = useState<ChatItem[]>([]);
  const [allScreenshots, setAllScreenshots] = useState<ScreenshotItem[]>([]);
  const [workspaceFiles, setWorkspaceFiles] = useState<WorkspaceFileEntry[]>([]);
  const [artifacts, setArtifacts] = useState<ExportedArtifact[]>([]);
  const [selectedArtifactId, setSelectedArtifactId] = useState<string | null>(
    null
  );
  const [exportInfo, setExportInfo] = useState<ExportMetadata | null>(null);
  const [cachedLatest, setCachedLatest] = useState<{
    glbSizeBytes: number;
    blendSizeBytes: number;
    updatedAt: number;
  } | null>(null);
  const [localGlbUrl, setLocalGlbUrl] = useState<string | null>(null);
  const [expandedTools, setExpandedTools] = useState<Record<string, boolean>>(
    {}
  );

  // @file mention autocomplete state
  const [mentionQuery, setMentionQuery] = useState<string | null>(null);

  const abortRef = useRef<AbortController | null>(null);
  const chatEndRef = useRef<HTMLDivElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const glbInputRef = useRef<HTMLInputElement | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);

  useEffect(() => {
    if (typeof window !== 'undefined') {
      const tab = new URLSearchParams(window.location.search).get('tab');
      if (
        tab === 'preview' ||
        tab === 'gallery' ||
        tab === 'vm' ||
        tab === 'files'
      ) {
        setActiveTab(tab);
      }
    }
    fetch('/api/config')
      .then((r) => r.json())
      .then((data: EnvStatus) => {
        setEnvStatus(data);
        setVmProvider(data.vmProvider);
      })
      .catch(() => {});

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
      .catch(() => {});
  }, []);

  useEffect(() => {
    chatEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [chatItems, statusBanner]);

  const mentionCandidates = useMemo(() => {
    if (mentionQuery === null) return [];
    const q = mentionQuery.toLowerCase();
    return workspaceFiles
      .filter(
        (f) =>
          f.name.toLowerCase().includes(q) || f.path.toLowerCase().includes(q)
      )
      .slice(0, 6);
  }, [mentionQuery, workspaceFiles]);

  async function refreshWorkspaceFiles(targetSandboxId?: string | null) {
    const id = targetSandboxId ?? sandboxId;
    if (!id) return;
    try {
      const res = await fetch(`/api/sandbox/${encodeURIComponent(id)}/files`);
      if (res.ok) {
        const data = (await res.json()) as { files?: WorkspaceFileEntry[] };
        if (Array.isArray(data.files)) {
          setWorkspaceFiles(data.files);
        }
      }
    } catch {
      // ignore
    }
  }

  async function ensureSandboxStarted(): Promise<string> {
    if (sandboxId) return sandboxId;
    setVmBooting(true);
    setStatusBanner('Booting Creative Linux VM (/workspace ready in ~1-2s)...');
    try {
      const res = await fetch('/api/sandbox', { method: 'POST' });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || 'Failed to start VM');
      }
      setSandboxId(data.sandboxId);
      if (data.streamUrl) setStreamUrl(data.streamUrl);
      if (data.provider) setVmProvider(data.provider);
      void refreshWorkspaceFiles(data.sandboxId);
      return data.sandboxId as string;
    } finally {
      setVmBooting(false);
    }
  }

  async function handleStartVm() {
    if (vmBooting || isBuilding) return;
    try {
      await ensureSandboxStarted();
      setActiveTab('vm');
      setStatusBanner(null);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setStatusBanner(`VM error: ${msg}`);
    }
  }

  async function handleKillVm() {
    if (!sandboxId || isBuilding) return;
    const idToKill = sandboxId;
    setSandboxId(null);
    setStreamUrl(null);
    setExportInfo(null);
    setWorkspaceFiles([]);
    setArtifacts([]);
    setSelectedArtifactId(null);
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

  async function uploadRawFilesToSandbox(
    targetSandboxId: string,
    files: File[]
  ): Promise<WorkspaceFileEntry[]> {
    if (files.length === 0) return [];
    const formData = new FormData();
    formData.set('folder', 'uploads');
    for (const f of files) {
      formData.append('files', f, f.name);
    }
    const res = await fetch(
      `/api/sandbox/${encodeURIComponent(targetSandboxId)}/files`,
      {
        method: 'POST',
        body: formData,
      }
    );
    const data = (await res.json()) as {
      uploaded?: WorkspaceFileEntry[];
      files?: WorkspaceFileEntry[];
      error?: string;
    };
    if (!res.ok) {
      throw new Error(data.error || 'Failed to upload files to VM workspace');
    }
    if (Array.isArray(data.files)) {
      setWorkspaceFiles(data.files);
    }
    return data.uploaded || [];
  }

  async function handleExplorerUpload(fileList: FileList | File[]) {
    const arr = Array.from(fileList);
    if (arr.length === 0) return;
    setIsUploadingFiles(true);
    try {
      const activeId = await ensureSandboxStarted();
      setStatusBanner(`Uploading ${arr.length} file(s) to /workspace/uploads/...`);
      await uploadRawFilesToSandbox(activeId, arr);
      setStatusBanner(null);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setStatusBanner(`Upload error: ${msg}`);
    } finally {
      setIsUploadingFiles(false);
    }
  }

  async function stageComposerFiles(files: FileList | File[]) {
    const arr = Array.from(files).slice(0, 6);
    if (arr.length === 0) return;

    const staged: PendingAttachment[] = [];
    for (const file of arr) {
      const kind = classifyBrowserFile(file);
      let previewDataUrl: string | undefined;
      let inlineImage: ReferenceImageInput | undefined;
      if (kind === 'image' && !/\.svg$/i.test(file.name)) {
        try {
          const decoded = await createInlineImageRef(file);
          previewDataUrl = decoded.dataUrl;
          inlineImage = decoded.ref;
        } catch {
          // Non-fatal; file still uploads in full resolution to /workspace/uploads/
        }
      }
      staged.push({
        id: `att-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        file,
        name: file.name,
        sizeBytes: file.size,
        kind,
        previewDataUrl,
        inlineImage,
      });
    }

    setPendingAttachments((prev) => [...prev, ...staged].slice(0, 6));
  }

  function handlePromptChange(val: string) {
    setPromptInput(val);
    const cursor = textareaRef.current?.selectionStart ?? val.length;
    const beforeCursor = val.slice(0, cursor);
    const match = beforeCursor.match(/(?:^|\s)@([a-zA-Z0-9._/-]*)$/);
    if (match) {
      setMentionQuery(match[1]);
    } else {
      setMentionQuery(null);
    }
  }

  function insertMentionToken(filename: string) {
    const val = promptInput;
    const cursor = textareaRef.current?.selectionStart ?? val.length;
    const before = val.slice(0, cursor);
    const after = val.slice(cursor);
    const replaced = before.replace(/@([a-zA-Z0-9._/-]*)$/, `@${filename} `);
    const nextVal =
      replaced !== before ? `${replaced}${after}` : `${val}${val && !val.endsWith(' ') ? ' ' : ''}@${filename} `;
    setPromptInput(nextVal);
    setMentionQuery(null);
    textareaRef.current?.focus();
  }

  function handlePreviewWorkspaceFile(entry: WorkspaceFileEntry) {
    const existing = artifacts.find((a) => a.path === entry.path);
    if (existing) {
      setSelectedArtifactId(existing.id);
      setActiveTab('preview');
      return;
    }
    const adHoc: ExportedArtifact = {
      id: `view-${entry.path}-${entry.updatedAt}`,
      version: artifacts.length + 1,
      filename: entry.name,
      path: entry.path,
      kind: entry.kind === 'code' ? 'other' : entry.kind,
      mimeType: entry.mimeType,
      sizeBytes: entry.sizeBytes,
      label: entry.name,
      timestamp: entry.updatedAt,
    };
    setArtifacts((prev) => [...prev, adHoc]);
    setSelectedArtifactId(adHoc.id);
    setActiveTab('preview');
  }

  async function handleSubmitPrompt(
    customPrompt?: string,
    overrideMode?: StudioAgentMode
  ) {
    const rawText = (customPrompt ?? promptInput).trim();
    const attached = customPrompt ? [] : pendingAttachments;
    if ((!rawText && attached.length === 0) || isBuilding) return;

    const effectiveMode = overrideMode ?? agentMode;
    const text =
      rawText ||
      'Inspect the attached media file(s) and enhance or process them cleanly.';

    setPromptInput('');
    setMentionQuery(null);
    if (!customPrompt) {
      setPendingAttachments([]);
    }
    setIsBuilding(true);
    setStatusBanner('Connecting to deepseek/deepseek-v4.1-flash-1214 & Creative VM...');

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
        userImages: attached
          .map((a) => a.previewDataUrl)
          .filter((u): u is string => Boolean(u)),
        userAttachments: attached
          .filter((a) => !a.previewDataUrl)
          .map((a) => a.name),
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
      let activeSandboxId = sandboxId;
      let uploadedPaths: string[] = [];

      // If binary files (video, audio, 3D, full-res images) are attached, upload them straight to /workspace/uploads/
      if (attached.length > 0) {
        activeSandboxId = await ensureSandboxStarted();
        setStatusBanner(
          `Staging ${attached.length} file(s) into /workspace/uploads/...`
        );
        const uploaded = await uploadRawFilesToSandbox(
          activeSandboxId,
          attached.map((a) => a.file)
        );
        uploadedPaths = uploaded.map((u) => u.path);
      }

      const inlineImages: ReferenceImageInput[] = attached
        .map((a) => a.inlineImage)
        .filter((r): r is ReferenceImageInput => Boolean(r))
        .slice(0, 4);

      const res = await fetch('/api/agent/stream', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          prompt: text,
          images: inlineImages,
          uploadedPaths,
          artifactsHistory: artifacts,
          mode: effectiveMode,
          sandboxId: activeSandboxId,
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
          ? 'Run stopped by user.'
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

      case 'workspace_updated':
        setWorkspaceFiles(event.files);
        break;

      case 'todo_updated':
        setChatItems((prev) =>
          prev.map((item) =>
            item.id === assistantId ? { ...item, todoSteps: event.steps } : item
          )
        );
        break;

      case 'plan_proposed':
        setChatItems((prev) =>
          prev.map((item) =>
            item.id === assistantId
              ? {
                  ...item,
                  planProposal: {
                    summary: event.summary,
                    approvedPrompt: event.approvedPrompt,
                    steps: event.steps,
                  },
                }
              : item
          )
        );
        break;

      case 'question_asked':
        setChatItems((prev) =>
          prev.map((item) =>
            item.id === assistantId
              ? { ...item, question: event.payload }
              : item
          )
        );
        break;

      case 'artifact_exported':
        setArtifacts((prev) => {
          const filtered = prev.filter((a) => a.id !== event.artifact.id);
          return [...filtered, event.artifact];
        });
        setSelectedArtifactId(event.artifact.id);
        setActiveTab('preview');
        setChatItems((prev) =>
          prev.map((item) =>
            item.id === assistantId
              ? {
                  ...item,
                  artifacts: [...(item.artifacts || []), event.artifact],
                }
              : item
          )
        );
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
                    'Finished task inside the Creative VM.',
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

  const latestShot =
    allScreenshots.length > 0 ? allScreenshots[allScreenshots.length - 1] : null;
  const latestArtifact =
    artifacts.length > 0 ? artifacts[artifacts.length - 1] : null;

  const fallbackGlbUrl =
    localGlbUrl ??
    (sandboxId && exportInfo
      ? `/api/sandbox/${encodeURIComponent(sandboxId)}/download?format=glb&inline=1&t=${exportInfo.timestamp}`
      : cachedLatest
      ? `/api/latest-export?format=glb&inline=1&t=${cachedLatest.updatedAt}`
      : null);

  const primaryDownloadHref =
    latestArtifact && sandboxId
      ? `/api/sandbox/${encodeURIComponent(sandboxId)}/files?path=${encodeURIComponent(latestArtifact.path)}&download=1`
      : sandboxId && exportInfo
      ? `/api/sandbox/${encodeURIComponent(sandboxId)}/download?format=glb`
      : cachedLatest
      ? `/api/latest-export?format=glb`
      : undefined;

  const primaryDownloadLabel = latestArtifact
    ? `Download v${latestArtifact.version} (${latestArtifact.filename.split('.').pop()?.toUpperCase() || 'FILE'})`
    : 'Download Latest';

  const skillCount = envStatus?.skills?.length ?? 0;
  const mcpCount =
    envStatus?.mcpServers?.filter((m) => m.enabled).length ?? 0;

  return (
    <div className="flex h-screen w-full flex-col overflow-hidden bg-[#090b10] text-slate-100">
      {/* Top Studio Header */}
      <header className="relative flex flex-wrap items-center justify-between gap-3 border-b border-slate-800/80 bg-[#0d1017] px-5 py-3">
        <div className="flex items-center gap-3">
          <div className="flex h-9 w-9 items-center justify-center rounded-lg bg-gradient-to-br from-orange-500 via-amber-500 to-rose-500 shadow-lg shadow-orange-500/20">
            <Wand2 className="h-5 w-5 text-white" />
          </div>
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <h1 className="text-sm font-semibold tracking-tight text-white">
                Creative VM Studio
              </h1>
              <span className="rounded-full border border-orange-500/30 bg-orange-500/10 px-2 py-0.5 text-[10px] font-medium text-orange-300">
                Image • Video • 3D Agent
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

        {/* VM Session, Skills/MCP & Latest Export Controls */}
        <div className="flex flex-wrap items-center gap-2">
          {/* Skills & MCP Popover Trigger */}
          <div className="relative">
            <button
              type="button"
              onClick={() => setShowToolsPopover((v) => !v)}
              className="flex items-center gap-1.5 rounded-lg border border-slate-800 bg-slate-900/90 px-2.5 py-1.5 text-xs text-slate-300 transition hover:border-slate-700 hover:text-white"
            >
              <Plug className="h-3.5 w-3.5 text-sky-400" />
              <span>{skillCount} Skills</span>
              <span className="text-slate-600">•</span>
              <span>{mcpCount + 1} MCP</span>
            </button>

            {showToolsPopover && (
              <div className="absolute right-0 top-10 z-50 w-80 rounded-xl border border-slate-700/80 bg-[#0e121b] p-3.5 shadow-2xl">
                <div className="mb-2 flex items-center justify-between">
                  <span className="text-xs font-semibold text-white">
                    Dynamic Skills & MCP Bridges
                  </span>
                  <button
                    type="button"
                    onClick={() => setShowToolsPopover(false)}
                    className="text-slate-400 hover:text-white"
                  >
                    <X className="h-3.5 w-3.5" />
                  </button>
                </div>

                <div className="mb-2 text-[10px] font-semibold uppercase tracking-wider text-slate-500">
                  MCP Servers
                </div>
                <div className="mb-3 space-y-1 text-[11px]">
                  <div className="flex items-center justify-between rounded-md border border-slate-800 bg-slate-900/70 px-2 py-1">
                    <span className="font-mono text-emerald-300">
                      blender-mcp
                    </span>
                    <span className="text-[10px] text-slate-400">
                      Built-in :9876
                    </span>
                  </div>
                  {(envStatus?.mcpServers || []).map((srv) => (
                    <div
                      key={srv.name}
                      className="flex items-center justify-between rounded-md border border-slate-800 bg-slate-900/70 px-2 py-1"
                    >
                      <span className="font-mono text-sky-300">{srv.name}</span>
                      <span className="text-[10px] text-slate-400">
                        {srv.transport}
                      </span>
                    </div>
                  ))}
                  {mcpCount === 0 && (
                    <p className="text-[10px] text-slate-500">
                      Add external MCP servers in <code>mcp.config.json</code> or{' '}
                      <code>MCP_SERVERS_JSON</code>.
                    </p>
                  )}
                </div>

                <div className="mb-1.5 text-[10px] font-semibold uppercase tracking-wider text-slate-500">
                  On-Demand SKILL.md Catalog ({skillCount})
                </div>
                <div className="max-h-44 space-y-1 overflow-y-auto pr-1 text-[11px]">
                  {(envStatus?.skills || []).map((sk) => (
                    <div
                      key={sk.name}
                      className="rounded-md border border-slate-800/80 bg-slate-950/60 px-2 py-1.5"
                    >
                      <div className="font-mono text-[10px] text-orange-300">
                        {sk.name}
                      </div>
                      <div className="mt-0.5 line-clamp-2 text-[10px] text-slate-400">
                        {sk.description}
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>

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
              {vmBooting ? 'Booting VM...' : 'Start Creative VM'}
            </button>
          )}

          {/* Primary Export Download */}
          <a
            href={primaryDownloadHref}
            aria-disabled={!primaryDownloadHref}
            className={`flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-medium transition ${
              primaryDownloadHref
                ? 'bg-orange-500 text-white shadow-md shadow-orange-500/20 hover:bg-orange-400'
                : 'cursor-not-allowed border border-slate-800 bg-slate-900/50 text-slate-500'
            }`}
          >
            <Download className="h-3.5 w-3.5" />
            {primaryDownloadLabel}
            {latestArtifact ? (
              <span className="rounded bg-black/25 px-1.5 py-0.5 text-[10px]">
                {formatBytes(latestArtifact.sizeBytes)}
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
              <strong>
                Environment setup needed in <code>.env.local</code>:
              </strong>{' '}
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
        {/* Left Column: Agentic Multi-Turn Chat & Execution Trace */}
        <aside className="flex w-full shrink-0 flex-col border-b border-slate-800/80 bg-[#0c0f16] lg:max-w-[460px] lg:border-b-0 lg:border-r">
          <div className="flex-1 space-y-4 overflow-y-auto p-4">
            {chatItems.length === 0 ? (
              <div className="space-y-4 pt-1">
                <div className="rounded-xl border border-slate-800/90 bg-slate-900/40 p-4">
                  <div className="mb-1.5 flex items-center gap-2 text-xs font-semibold text-orange-300">
                    <Sparkles className="h-3.5 w-3.5" />
                    Agentic Creative VM Studio
                  </div>
                  <p className="text-xs leading-relaxed text-slate-400">
                    Upload photos, videos, audio, or 3D files—or prompt from
                    scratch.{' '}
                    <code className="text-slate-300">
                      deepseek/deepseek-v4.1-flash-1214
                    </code>{' '}
                    uses Blender, FFmpeg, GIMP, Inkscape, ImageMagick, Python,
                    AI Image Gen, and MCP tools inside an isolated Linux VM,
                    visually verifies every edit, and refines across turns from
                    your advice.
                  </p>
                </div>

                <div className="space-y-2">
                  <div className="text-[11px] font-medium uppercase tracking-wider text-slate-500">
                    Try a Cross-Media Starter Prompt
                  </div>
                  {STARTER_PROMPTS.map((preset) => (
                    <button
                      key={preset.title}
                      type="button"
                      disabled={isBuilding}
                      onClick={() => handleSubmitPrompt(preset.prompt)}
                      className="group w-full rounded-xl border border-slate-800/80 bg-slate-900/40 p-3 text-left transition hover:border-orange-500/40 hover:bg-slate-900/90"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-xs font-medium text-slate-200 group-hover:text-orange-300">
                          {preset.title}
                        </span>
                        <span className="rounded bg-slate-800 px-1.5 py-0.5 text-[9px] font-medium text-slate-400">
                          {preset.badge}
                        </span>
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
                        : 'Creative Studio Agent (DeepSeek V4.1 Flash)'}
                    </span>
                    {msg.isStreaming && (
                      <span className="flex items-center gap-1 text-orange-400">
                        <Loader2 className="h-3 w-3 animate-spin" />
                        Working
                      </span>
                    )}
                  </div>

                  {/* Live Todo Checklist */}
                  {msg.todoSteps && msg.todoSteps.length > 0 && (
                    <div className="mb-2.5 rounded-lg border border-slate-800 bg-slate-950/80 p-2.5">
                      <div className="mb-1.5 flex items-center gap-1.5 text-[10px] font-semibold uppercase tracking-wider text-slate-400">
                        <ListChecks className="h-3.5 w-3.5 text-orange-400" />
                        Agent Task Plan
                      </div>
                      <div className="space-y-1">
                        {msg.todoSteps.map((step) => (
                          <div
                            key={step.id}
                            className="flex items-center gap-2 text-[11px]"
                          >
                            {step.status === 'done' ? (
                              <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-emerald-400" />
                            ) : step.status === 'in_progress' ? (
                              <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin text-orange-400" />
                            ) : (
                              <Circle className="h-3.5 w-3.5 shrink-0 text-slate-600" />
                            )}
                            <span
                              className={
                                step.status === 'done'
                                  ? 'text-slate-400 line-through'
                                  : step.status === 'in_progress'
                                  ? 'font-medium text-slate-100'
                                  : 'text-slate-400'
                              }
                            >
                              {step.title}
                            </span>
                          </div>
                        ))}
                      </div>
                    </div>
                  )}

                  {/* Tool Call Steps */}
                  {msg.tools.length > 0 && (
                    <div className="mb-2.5 space-y-1.5">
                      {msg.tools.map((toolItem) => {
                        const isExpanded = Boolean(
                          expandedTools[toolItem.toolCallId]
                        );
                        const codeOrCmd =
                          typeof toolItem.args.code === 'string'
                            ? toolItem.args.code
                            : typeof toolItem.args.command === 'string'
                            ? toolItem.args.command
                            : null;

                        return (
                          <div
                            key={toolItem.toolCallId}
                            className="overflow-hidden rounded-lg border border-slate-800 bg-slate-950/70"
                          >
                            <button
                              type="button"
                              onClick={() =>
                                toggleToolExpand(toolItem.toolCallId)
                              }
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
                                {codeOrCmd ? (
                                  <pre className="max-h-52 overflow-auto whitespace-pre-wrap text-emerald-300/90">
                                    {codeOrCmd}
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
                          <span className="absolute bottom-1 left-1 max-w-[92%] truncate rounded bg-black/75 px-1.5 py-0.5 text-[9px] text-slate-200">
                            {shot.label}
                          </span>
                        </button>
                      ))}
                    </div>
                  )}

                  {/* Inline Published Deliverable Cards */}
                  {msg.artifacts && msg.artifacts.length > 0 && (
                    <div className="mb-2.5 space-y-1.5">
                      {msg.artifacts.map((art) => (
                        <button
                          key={art.id}
                          type="button"
                          onClick={() => {
                            setSelectedArtifactId(art.id);
                            setActiveTab('preview');
                          }}
                          className="flex w-full items-center justify-between gap-2 rounded-lg border border-orange-500/30 bg-orange-500/10 px-3 py-2 text-left transition hover:border-orange-400/60 hover:bg-orange-500/15"
                        >
                          <div className="min-w-0">
                            <div className="flex items-center gap-1.5 text-[11px] font-semibold text-orange-200">
                              <span className="rounded bg-orange-500/25 px-1.5 py-0.5 text-[9px] uppercase">
                                v{art.version} · {art.kind}
                              </span>
                              <span className="truncate">{art.label}</span>
                            </div>
                            <div className="mt-0.5 truncate font-mono text-[10px] text-orange-200/70">
                              {art.filename} ({formatBytes(art.sizeBytes)})
                            </div>
                          </div>
                          <span className="shrink-0 text-[10px] font-medium text-orange-300">
                            Inspect →
                          </span>
                        </button>
                      ))}
                    </div>
                  )}

                  {/* User Attached Images & Media Badges */}
                  {msg.userImages && msg.userImages.length > 0 && (
                    <div className="mb-2 flex flex-wrap gap-1.5">
                      {msg.userImages.map((dataUrl, idx) => (
                        <img
                          key={idx}
                          src={dataUrl}
                          alt={`Upload ${idx + 1}`}
                          className="h-20 w-20 rounded-lg border border-orange-500/30 object-cover"
                        />
                      ))}
                    </div>
                  )}
                  {msg.userAttachments && msg.userAttachments.length > 0 && (
                    <div className="mb-2 flex flex-wrap gap-1.5">
                      {msg.userAttachments.map((name, idx) => (
                        <span
                          key={idx}
                          className="inline-flex items-center gap-1 rounded-md border border-orange-500/30 bg-orange-950/50 px-2 py-1 font-mono text-[10px] text-orange-200"
                        >
                          <Paperclip className="h-3 w-3" />
                          {name}
                        </span>
                      ))}
                    </div>
                  )}

                  {/* Assistant / User Text */}
                  {msg.text && (
                    <div className="whitespace-pre-wrap leading-relaxed text-slate-200">
                      {msg.text}
                    </div>
                  )}

                  {/* Plan-First Approval Card */}
                  {msg.planProposal && !msg.isStreaming && (
                    <div className="mt-3 rounded-lg border border-sky-500/35 bg-sky-500/10 p-3">
                      <div className="mb-1.5 flex items-center gap-1.5 text-[11px] font-semibold text-sky-200">
                        <ClipboardList className="h-3.5 w-3.5" />
                        Ready to Execute Plan?
                      </div>
                      <p className="mb-2.5 text-[11px] text-slate-300">
                        Approve to run inside the VM, or reply below with
                        adjustments first.
                      </p>
                      <div className="flex flex-wrap gap-2">
                        <button
                          type="button"
                          disabled={isBuilding}
                          onClick={() => {
                            setAgentMode('deep');
                            void handleSubmitPrompt(
                              msg.planProposal!.approvedPrompt,
                              'deep'
                            );
                          }}
                          className="rounded-lg bg-orange-500 px-3 py-1.5 text-[11px] font-medium text-white transition hover:bg-orange-400 disabled:opacity-50"
                        >
                          Approve & Run (Deep + QA)
                        </button>
                        <button
                          type="button"
                          disabled={isBuilding}
                          onClick={() => {
                            setAgentMode('fast');
                            void handleSubmitPrompt(
                              msg.planProposal!.approvedPrompt,
                              'fast'
                            );
                          }}
                          className="rounded-lg border border-slate-700 bg-slate-900 px-3 py-1.5 text-[11px] font-medium text-slate-200 transition hover:border-slate-500 disabled:opacity-50"
                        >
                          Run Fast
                        </button>
                      </div>
                    </div>
                  )}

                  {/* Clarifying Question Option Card */}
                  {msg.question && !msg.isStreaming && (
                    <div className="mt-3 rounded-lg border border-violet-500/35 bg-violet-500/10 p-3">
                      <div className="mb-2 text-[11px] font-semibold text-violet-200">
                        {msg.question.question}
                      </div>
                      <div className="space-y-1.5">
                        {msg.question.options.map((opt, idx) => (
                          <button
                            key={idx}
                            type="button"
                            disabled={isBuilding}
                            onClick={() => void handleSubmitPrompt(opt)}
                            className="flex w-full items-center justify-between gap-2 rounded-lg border border-violet-500/30 bg-slate-950/70 px-2.5 py-1.5 text-left text-[11px] text-slate-200 transition hover:border-violet-400 hover:bg-violet-500/20 disabled:opacity-50"
                          >
                            <span>{opt}</span>
                            {idx === (msg.question?.recommendedIndex ?? 0) && (
                              <span className="shrink-0 rounded bg-violet-500/25 px-1.5 py-0.5 text-[9px] text-violet-200">
                                Recommended
                              </span>
                            )}
                          </button>
                        ))}
                      </div>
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
              void handleSubmitPrompt();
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
                void stageComposerFiles(e.dataTransfer.files);
              }
            }}
            className={`relative border-t border-slate-800/80 bg-[#0a0d13] p-3.5 transition ${
              isDraggingOver ? 'ring-2 ring-inset ring-orange-500/60' : ''
            }`}
          >
            <input
              ref={fileInputRef}
              type="file"
              accept="image/*,video/*,audio/*,.glb,.gltf,.obj,.stl,.blend,.svg,.srt,.txt,.json"
              multiple
              className="hidden"
              onChange={(e) => {
                if (e.target.files?.length) {
                  void stageComposerFiles(e.target.files);
                  e.target.value = '';
                }
              }}
            />

            {/* @file Mention Autocomplete Popover */}
            {mentionCandidates.length > 0 && (
              <div className="absolute bottom-full left-3.5 right-3.5 z-40 mb-1.5 overflow-hidden rounded-xl border border-slate-700 bg-[#0f131d] shadow-2xl">
                <div className="border-b border-slate-800 px-3 py-1.5 text-[10px] font-semibold uppercase tracking-wider text-slate-400">
                  Reference /workspace File
                </div>
                {mentionCandidates.map((entry) => (
                  <button
                    key={entry.path}
                    type="button"
                    onClick={() => insertMentionToken(entry.name)}
                    className="flex w-full items-center justify-between gap-2 px-3 py-1.5 text-left text-xs hover:bg-slate-800/80"
                  >
                    <span className="flex items-center gap-1.5 font-medium text-slate-200">
                      <AtSign className="h-3 w-3 text-orange-400" />
                      {entry.name}
                    </span>
                    <span className="font-mono text-[10px] text-slate-500">
                      {entry.folder}/ · {entry.kind}
                    </span>
                  </button>
                ))}
              </div>
            )}

            {/* 3-Mode Composer Switcher */}
            <div className="mb-2 flex items-center justify-between gap-2">
              <div className="inline-flex rounded-lg border border-slate-800 bg-slate-900/90 p-0.5 text-[11px]">
                <button
                  type="button"
                  disabled={isBuilding}
                  onClick={() => setAgentMode('fast')}
                  className={`flex items-center gap-1 rounded-md px-2 py-1 font-medium transition ${
                    agentMode === 'fast'
                      ? 'bg-slate-800 text-slate-100'
                      : 'text-slate-400 hover:text-slate-200'
                  }`}
                >
                  <Zap className="h-3 w-3 text-amber-400" />
                  Fast
                </button>
                <button
                  type="button"
                  disabled={isBuilding}
                  onClick={() => setAgentMode('deep')}
                  className={`flex items-center gap-1 rounded-md px-2 py-1 font-medium transition ${
                    agentMode === 'deep'
                      ? 'bg-orange-500/20 text-orange-300'
                      : 'text-slate-400 hover:text-slate-200'
                  }`}
                >
                  <Sparkles className="h-3 w-3" />
                  Deep + QA
                </button>
                <button
                  type="button"
                  disabled={isBuilding}
                  onClick={() => setAgentMode('plan')}
                  className={`flex items-center gap-1 rounded-md px-2 py-1 font-medium transition ${
                    agentMode === 'plan'
                      ? 'bg-sky-500/20 text-sky-300'
                      : 'text-slate-400 hover:text-slate-200'
                  }`}
                >
                  <ClipboardList className="h-3 w-3" />
                  Plan-First
                </button>
              </div>
              <span className="truncate text-[10px] text-slate-400">
                DeepSeek V4.1 Flash
              </span>
            </div>

            {/* Staged Multi-Format Attachments */}
            {pendingAttachments.length > 0 && (
              <div className="mb-2 flex flex-wrap gap-2">
                {pendingAttachments.map((att) => (
                  <div
                    key={att.id}
                    className="group relative flex items-center gap-1.5 overflow-hidden rounded-lg border border-slate-700 bg-slate-900 pr-6 text-[10px] text-slate-200"
                  >
                    {att.previewDataUrl ? (
                      <img
                        src={att.previewDataUrl}
                        alt={att.name}
                        className="h-11 w-11 object-cover"
                      />
                    ) : (
                      <div className="flex h-11 w-10 items-center justify-center bg-slate-800">
                        {att.kind === 'video' ? (
                          <Film className="h-4 w-4 text-violet-400" />
                        ) : att.kind === 'audio' ? (
                          <Music className="h-4 w-4 text-emerald-400" />
                        ) : att.kind === '3d' ? (
                          <Box className="h-4 w-4 text-orange-400" />
                        ) : (
                          <Paperclip className="h-4 w-4 text-slate-400" />
                        )}
                      </div>
                    )}
                    <div className="max-w-[110px] py-1">
                      <div className="truncate font-medium">{att.name}</div>
                      <div className="text-[9px] text-slate-500">
                        {formatBytes(att.sizeBytes)}
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={() =>
                        setPendingAttachments((prev) =>
                          prev.filter((p) => p.id !== att.id)
                        )
                      }
                      title="Remove attachment"
                      className="absolute right-1 top-1 flex h-4 w-4 items-center justify-center rounded-full bg-black/80 text-slate-200 hover:bg-red-500"
                    >
                      <X className="h-2.5 w-2.5" />
                    </button>
                  </div>
                ))}
              </div>
            )}

            <div className="relative">
              <textarea
                ref={textareaRef}
                rows={3}
                value={promptInput}
                onChange={(e) => handlePromptChange(e.target.value)}
                onPaste={(e) => {
                  const items = e.clipboardData?.files;
                  if (items && items.length > 0) {
                    e.preventDefault();
                    void stageComposerFiles(items);
                  }
                }}
                onKeyDown={(e) => {
                  if (e.key === 'Escape' && mentionQuery !== null) {
                    setMentionQuery(null);
                    return;
                  }
                  if (e.key === 'Enter' && !e.shiftKey) {
                    e.preventDefault();
                    void handleSubmitPrompt();
                  }
                }}
                placeholder={
                  sandboxId
                    ? 'Give refinement advice, type @file to reference workspace assets, or upload media...'
                    : 'Edit a photo/video, build a 3D scene, or drop files here...'
                }
                disabled={isBuilding}
                className="w-full resize-none rounded-xl border border-slate-800 bg-slate-900/80 px-3.5 py-2.5 pr-20 text-xs text-slate-100 placeholder-slate-500 focus:border-orange-500/60 focus:outline-none disabled:opacity-60"
              />

              <div className="absolute bottom-3 right-2.5 flex items-center gap-1.5">
                <button
                  type="button"
                  disabled={isBuilding || pendingAttachments.length >= 6}
                  onClick={() => fileInputRef.current?.click()}
                  title="Attach images, videos, audio, SVGs, or 3D files"
                  className="flex h-8 w-8 items-center justify-center rounded-lg border border-slate-700 bg-slate-800/90 text-slate-300 transition hover:border-orange-500/50 hover:text-orange-300 disabled:cursor-not-allowed disabled:opacity-40"
                >
                  <Paperclip className="h-3.5 w-3.5" />
                </button>

                {isBuilding ? (
                  <button
                    type="button"
                    onClick={handleStopGeneration}
                    title="Stop execution"
                    className="flex h-8 w-8 items-center justify-center rounded-lg bg-red-500/20 text-red-300 transition hover:bg-red-500/30"
                  >
                    <Square className="h-3.5 w-3.5 fill-current" />
                  </button>
                ) : (
                  <button
                    type="submit"
                    disabled={
                      !promptInput.trim() && pendingAttachments.length === 0
                    }
                    title="Run in Creative VM"
                    className="flex h-8 w-8 items-center justify-center rounded-lg bg-orange-500 text-white transition hover:bg-orange-400 disabled:cursor-not-allowed disabled:bg-slate-800 disabled:text-slate-600"
                  >
                    <Send className="h-3.5 w-3.5" />
                  </button>
                )}
              </div>
            </div>
            <div className="mt-1.5 flex items-center justify-between text-[10px] text-slate-500">
              <span>Enter to send • Drop images/videos/3D • Type @file</span>
              <span>PNG / SVG / MP4 / GLB / BLEND</span>
            </div>
          </form>
        </aside>

        {/* Right Column: Live VM, Unified Multi-Media Preview, Workspace Explorer & Vision Snapshots */}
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
                <Layers className="h-3.5 w-3.5 text-orange-400" />
                Output Preview
                {(artifacts.length > 0 || fallbackGlbUrl) && (
                  <span className="rounded-full bg-orange-500/25 px-1.5 py-0.5 text-[10px] text-orange-300">
                    {artifacts.length || 1}
                  </span>
                )}
              </button>

              <button
                type="button"
                onClick={() => setActiveTab('files')}
                className={`flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-medium transition ${
                  activeTab === 'files'
                    ? 'bg-slate-800 text-white'
                    : 'text-slate-400 hover:bg-slate-900 hover:text-slate-200'
                }`}
              >
                <FolderOpen className="h-3.5 w-3.5 text-amber-400" />
                Workspace Files ({workspaceFiles.length})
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
                      title="Live Creative Linux Virtual Machine Desktop"
                      className="h-full w-full border-0"
                      allow="clipboard-read; clipboard-write"
                    />
                    {!vmInteractive && (
                      <div
                        className="absolute inset-0 cursor-not-allowed bg-transparent"
                        title="View-only protection enabled while AI operates the VM. Toggle 'Interactive VM Control' above to click inside the VM."
                      />
                    )}
                  </div>
                ) : latestShot ? (
                  <div className="flex h-full w-full flex-col items-center justify-center bg-black p-4">
                    <img
                      src={latestShot.dataUrl}
                      alt={latestShot.label}
                      className="max-h-full max-w-full rounded-lg object-contain"
                    />
                    <span className="mt-2 text-xs text-slate-400">
                      Latest VM Snapshot: {latestShot.label}
                    </span>
                  </div>
                ) : (
                  <div className="flex h-full flex-col items-center justify-center px-6 text-center">
                    <div className="mb-4 flex h-14 w-14 items-center justify-center rounded-2xl border border-slate-800 bg-slate-900/90">
                      <Cpu className="h-7 w-7 text-slate-500" />
                    </div>
                    <h2 className="text-sm font-semibold text-slate-200">
                      Creative Linux Virtual Machine Standby
                    </h2>
                    <p className="mt-1.5 max-w-md text-xs leading-relaxed text-slate-400">
                      Prompt on the left or click{' '}
                      <strong className="text-slate-200">
                        Start Creative VM
                      </strong>{' '}
                      to boot a dedicated Linux desktop equipped with Blender
                      4.2, GIMP, Inkscape, FFmpeg, ImageMagick, Python CV/Video,
                      and MCP bridges.
                    </p>
                    <div className="mt-5 flex flex-wrap items-center justify-center gap-2.5 text-[11px] text-slate-500">
                      <span className="flex items-center gap-1 rounded-md border border-slate-800/90 bg-slate-900/50 px-2.5 py-1">
                        <Terminal className="h-3 w-3 text-orange-400" />
                        Bash + FFmpeg + Python CV
                      </span>
                      <span className="flex items-center gap-1 rounded-md border border-slate-800/90 bg-slate-900/50 px-2.5 py-1">
                        <Box className="h-3 w-3 text-amber-400" />
                        Blender 4.2 MCP + GIMP + Inkscape
                      </span>
                      <span className="flex items-center gap-1 rounded-md border border-slate-800/90 bg-slate-900/50 px-2.5 py-1">
                        <MousePointer className="h-3 w-3 text-emerald-400" />
                        X11 Computer Use (1280×720)
                      </span>
                      <span className="flex items-center gap-1 rounded-md border border-slate-800/90 bg-slate-900/50 px-2.5 py-1">
                        <Code2 className="h-3 w-3 text-sky-400" />
                        Dynamic Skills & Pluggable MCP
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
                <MediaPreviewStage
                  sandboxId={sandboxId}
                  artifacts={artifacts}
                  selectedArtifactId={selectedArtifactId}
                  onSelectArtifact={setSelectedArtifactId}
                  fallbackGlbUrl={fallbackGlbUrl}
                  fallbackExportedObjects={exportInfo?.exportedObjects}
                  onOpenLocalGlb={() => glbInputRef.current?.click()}
                />
              </div>
            )}

            {activeTab === 'files' && (
              <WorkspaceExplorer
                sandboxId={sandboxId}
                files={workspaceFiles}
                isUploading={isUploadingFiles}
                onRefresh={() => void refreshWorkspaceFiles()}
                onUploadFiles={(files) => void handleExplorerUpload(files)}
                onMentionFile={(entry) => insertMentionToken(entry.name)}
                onPreviewFile={handlePreviewWorkspaceFile}
              />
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
                      Image previews, 2×3 video keyframe contact sheets, audio
                      waveforms, Blender viewport renders, and Linux desktop
                      screenshots inspected by DeepSeek will appear here.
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
                          <span className="truncate font-medium text-slate-200">
                            Step {shot.step}: {shot.label}
                          </span>
                          <span
                            className={`shrink-0 rounded px-2 py-0.5 text-[10px] uppercase ${
                              shot.source === 'reference'
                                ? 'bg-purple-500/20 text-purple-300'
                                : shot.source === 'media'
                                ? 'bg-sky-500/20 text-sky-300'
                                : 'bg-slate-800 text-slate-400'
                            }`}
                          >
                            {shot.source === 'reference'
                              ? 'AI Generated'
                              : shot.source === 'media'
                              ? 'Media Inspect'
                              : shot.source}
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
