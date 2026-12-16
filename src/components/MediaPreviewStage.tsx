'use client';

import React, { useMemo, useState } from 'react';
import {
  Box,
  Columns2,
  Download,
  FileCode2,
  Film,
  Image as ImageIcon,
  Music,
  Repeat,
  Upload,
} from 'lucide-react';
import type { ExportedArtifact } from '@/lib/agent/events';
import { GlbViewer } from './GlbViewer';

interface MediaPreviewStageProps {
  sandboxId: string | null;
  artifacts: ExportedArtifact[];
  selectedArtifactId: string | null;
  onSelectArtifact: (id: string) => void;
  fallbackGlbUrl: string | null;
  fallbackExportedObjects?: string[];
  onOpenLocalGlb: () => void;
}

function formatBytes(bytes: number): string {
  if (!bytes) return '0 B';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function buildSandboxFileUrl(
  sandboxId: string,
  filePath: string,
  opts?: { download?: boolean; cacheBust?: number }
): string {
  const params = new URLSearchParams({ path: filePath });
  if (opts?.download) params.set('download', '1');
  if (opts?.cacheBust) params.set('t', String(opts.cacheBust));
  return `/api/sandbox/${encodeURIComponent(sandboxId)}/files?${params.toString()}`;
}

function KindBadgeIcon({ kind }: { kind: ExportedArtifact['kind'] }) {
  switch (kind) {
    case 'image':
      return <ImageIcon className="h-3.5 w-3.5 text-sky-400" />;
    case 'video':
      return <Film className="h-3.5 w-3.5 text-violet-400" />;
    case 'audio':
      return <Music className="h-3.5 w-3.5 text-emerald-400" />;
    case '3d':
      return <Box className="h-3.5 w-3.5 text-orange-400" />;
    default:
      return <FileCode2 className="h-3.5 w-3.5 text-slate-400" />;
  }
}

export function MediaPreviewStage({
  sandboxId,
  artifacts,
  selectedArtifactId,
  onSelectArtifact,
  fallbackGlbUrl,
  fallbackExportedObjects,
  onOpenLocalGlb,
}: MediaPreviewStageProps) {
  const [compareMode, setCompareMode] = useState(false);
  const [sliderPos, setSliderPos] = useState(50);
  const [videoLoop, setVideoLoop] = useState(true);
  const [playbackRate, setPlaybackRate] = useState(1);

  const activeArtifact = useMemo(() => {
    if (artifacts.length === 0) return null;
    return (
      artifacts.find((a) => a.id === selectedArtifactId) ||
      artifacts[artifacts.length - 1]
    );
  }, [artifacts, selectedArtifactId]);

  if (!activeArtifact && fallbackGlbUrl) {
    return (
      <div className="relative h-full w-full">
        <GlbViewer
          src={fallbackGlbUrl}
          exportedObjects={fallbackExportedObjects}
        />
      </div>
    );
  }

  if (!activeArtifact || !sandboxId) {
    return (
      <div className="flex h-full w-full flex-col items-center justify-center rounded-xl border border-slate-800/90 bg-[#0d1018] p-6 text-center">
        <div className="mb-3 flex items-center gap-2 text-slate-600">
          <ImageIcon className="h-7 w-7" />
          <Film className="h-7 w-7" />
          <Box className="h-7 w-7" />
        </div>
        <div className="text-sm font-medium text-slate-200">
          No Exported Output Yet
        </div>
        <p className="mt-1 max-w-md text-xs leading-relaxed text-slate-400">
          As soon as the AI exports an edited image, video, audio track, or 3D{' '}
          <code>.glb</code> model, it appears here automatically with{' '}
          <code>v1 / v2 / v3</code> refinement history, Before/After comparison,
          and 1-click download.
        </p>
        <button
          type="button"
          onClick={onOpenLocalGlb}
          className="mt-4 flex items-center gap-1.5 rounded-lg border border-slate-700 bg-slate-900 px-3 py-1.5 text-xs font-medium text-slate-200 transition hover:border-orange-500/50 hover:text-orange-300"
        >
          <Upload className="h-3.5 w-3.5" />
          Preview Local .glb File
        </button>
      </div>
    );
  }

  const inlineUrl = buildSandboxFileUrl(sandboxId, activeArtifact.path, {
    cacheBust: activeArtifact.timestamp,
  });
  const downloadUrl = buildSandboxFileUrl(sandboxId, activeArtifact.path, {
    download: true,
  });
  const beforeUrl = activeArtifact.compareBeforePath
    ? buildSandboxFileUrl(sandboxId, activeArtifact.compareBeforePath, {
        cacheBust: activeArtifact.timestamp,
      })
    : null;
  const blendDownloadUrl = activeArtifact.companionBlendPath
    ? buildSandboxFileUrl(sandboxId, activeArtifact.companionBlendPath, {
        download: true,
      })
    : null;

  const canCompareImage = activeArtifact.kind === 'image' && Boolean(beforeUrl);
  const metaWidth = activeArtifact.metadata?.width as number | undefined;
  const metaHeight = activeArtifact.metadata?.height as number | undefined;
  const metaDuration = activeArtifact.metadata?.duration_sec as number | undefined;
  const exportedObjects = Array.isArray(activeArtifact.metadata?.exported_objects)
    ? (activeArtifact.metadata?.exported_objects as string[])
    : fallbackExportedObjects;

  return (
    <div className="flex h-full w-full flex-col overflow-hidden rounded-xl border border-slate-800/90 bg-[#0d1018]">
      {/* Version & Action Toolbar */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-800/80 bg-[#0b0e15] px-3.5 py-2">
        <div className="flex flex-wrap items-center gap-1.5">
          {artifacts.map((art) => {
            const isSelected = art.id === activeArtifact.id;
            return (
              <button
                key={art.id}
                type="button"
                onClick={() => {
                  onSelectArtifact(art.id);
                  setCompareMode(false);
                }}
                className={`flex items-center gap-1.5 rounded-lg border px-2.5 py-1 text-[11px] font-medium transition ${
                  isSelected
                    ? 'border-orange-500/50 bg-orange-500/15 text-orange-200'
                    : 'border-slate-800 bg-slate-900/70 text-slate-400 hover:border-slate-700 hover:text-slate-200'
                }`}
              >
                <KindBadgeIcon kind={art.kind} />
                <span>v{art.version}</span>
                <span className="max-w-[120px] truncate text-[10px] opacity-80">
                  {art.label}
                </span>
              </button>
            );
          })}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div className="flex items-center gap-1.5 text-[10px] text-slate-400">
            <span className="rounded bg-slate-800/90 px-1.5 py-0.5 font-mono text-slate-300">
              {formatBytes(activeArtifact.sizeBytes)}
            </span>
            {metaWidth && metaHeight ? (
              <span className="rounded bg-slate-800/90 px-1.5 py-0.5 font-mono text-slate-300">
                {metaWidth}×{metaHeight}
              </span>
            ) : null}
            {metaDuration ? (
              <span className="rounded bg-slate-800/90 px-1.5 py-0.5 font-mono text-slate-300">
                {metaDuration.toFixed(1)}s
              </span>
            ) : null}
          </div>

          {canCompareImage && (
            <button
              type="button"
              onClick={() => setCompareMode((v) => !v)}
              className={`flex items-center gap-1 rounded-lg border px-2.5 py-1 text-[11px] font-medium transition ${
                compareMode
                  ? 'border-sky-500/50 bg-sky-500/15 text-sky-200'
                  : 'border-slate-700 bg-slate-900 text-slate-300 hover:border-slate-600'
              }`}
            >
              <Columns2 className="h-3.5 w-3.5" />
              {compareMode ? 'Split Compare ON' : 'Before / After'}
            </button>
          )}

          {activeArtifact.kind === 'video' && (
            <div className="flex items-center gap-1">
              <button
                type="button"
                onClick={() => setVideoLoop((v) => !v)}
                className={`flex items-center gap-1 rounded-lg border px-2 py-1 text-[11px] transition ${
                  videoLoop
                    ? 'border-violet-500/40 bg-violet-500/15 text-violet-200'
                    : 'border-slate-800 bg-slate-900 text-slate-400'
                }`}
              >
                <Repeat className="h-3 w-3" />
                Loop
              </button>
              <select
                value={playbackRate}
                onChange={(e) => setPlaybackRate(Number(e.target.value))}
                className="rounded-lg border border-slate-800 bg-slate-900 px-1.5 py-1 text-[11px] text-slate-300 focus:outline-none"
                title="Playback speed"
              >
                <option value={0.5}>0.5x</option>
                <option value={1}>1x</option>
                <option value={1.5}>1.5x</option>
                <option value={2}>2x</option>
              </select>
            </div>
          )}

          <a
            href={downloadUrl}
            className="flex items-center gap-1 rounded-lg bg-orange-500 px-2.5 py-1 text-[11px] font-medium text-white shadow-sm shadow-orange-500/20 transition hover:bg-orange-400"
          >
            <Download className="h-3 w-3" />
            Download
          </a>

          {blendDownloadUrl && (
            <a
              href={blendDownloadUrl}
              className="flex items-center gap-1 rounded-lg border border-slate-700 bg-slate-800 px-2.5 py-1 text-[11px] font-medium text-slate-200 transition hover:bg-slate-700"
            >
              <Download className="h-3 w-3" />
              .blend
            </a>
          )}
        </div>
      </div>

      {/* Main Media Viewport */}
      <div className="relative flex flex-1 items-center justify-center overflow-hidden bg-[#06080d] p-4">
        {activeArtifact.kind === '3d' && (
          <div className="h-full w-full">
            <GlbViewer src={inlineUrl} exportedObjects={exportedObjects} />
          </div>
        )}

        {activeArtifact.kind === 'image' && (
          compareMode && beforeUrl ? (
            <div className="relative flex h-full w-full max-w-4xl flex-col items-center justify-center gap-3">
              <div className="relative flex max-h-[82%] max-w-full select-none items-center justify-center overflow-hidden rounded-lg border border-slate-800 bg-black">
                {/* After (base layer) */}
                <img
                  src={inlineUrl}
                  alt={`After: ${activeArtifact.label}`}
                  className="max-h-[65vh] max-w-full object-contain"
                />
                {/* Before (clipped overlay) */}
                <div
                  className="pointer-events-none absolute inset-0 overflow-hidden"
                  style={{ clipPath: `inset(0 ${100 - sliderPos}% 0 0)` }}
                >
                  <img
                    src={beforeUrl}
                    alt="Before"
                    className="h-full w-full object-contain"
                  />
                </div>
                {/* Vertical Split Divider */}
                <div
                  className="pointer-events-none absolute bottom-0 top-0 w-0.5 bg-sky-400 shadow-[0_0_8px_rgba(56,189,248,0.8)]"
                  style={{ left: `${sliderPos}%` }}
                />
                <span className="absolute left-3 top-3 rounded bg-black/75 px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-slate-200">
                  Before
                </span>
                <span className="absolute right-3 top-3 rounded bg-sky-500/80 px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-white">
                  After (v{activeArtifact.version})
                </span>
              </div>
              <div className="flex w-full max-w-md items-center gap-3 text-[11px] text-slate-400">
                <span>Before</span>
                <input
                  type="range"
                  min={0}
                  max={100}
                  value={sliderPos}
                  onChange={(e) => setSliderPos(Number(e.target.value))}
                  className="flex-1 accent-sky-400"
                />
                <span>After</span>
              </div>
            </div>
          ) : (
            <img
              src={inlineUrl}
              alt={activeArtifact.label}
              className="max-h-full max-w-full rounded-lg border border-slate-800/80 object-contain shadow-2xl"
            />
          )
        )}

        {activeArtifact.kind === 'video' && (
          <video
            key={`${activeArtifact.id}-${activeArtifact.timestamp}`}
            src={inlineUrl}
            controls
            autoPlay
            loop={videoLoop}
            ref={(el) => {
              if (el) el.playbackRate = playbackRate;
            }}
            className="max-h-full max-w-full rounded-lg border border-slate-800 bg-black shadow-2xl"
          />
        )}

        {activeArtifact.kind === 'audio' && (
          <div className="flex w-full max-w-lg flex-col items-center gap-4 rounded-2xl border border-slate-800 bg-slate-900/70 p-8 text-center">
            <div className="flex h-16 w-16 items-center justify-center rounded-2xl bg-emerald-500/15 text-emerald-400">
              <Music className="h-8 w-8" />
            </div>
            <div>
              <div className="text-sm font-semibold text-slate-100">
                {activeArtifact.label}
              </div>
              <div className="mt-0.5 font-mono text-xs text-slate-400">
                {activeArtifact.filename}
              </div>
            </div>
            <audio
              key={activeArtifact.id}
              src={inlineUrl}
              controls
              className="w-full"
            />
          </div>
        )}

        {activeArtifact.kind === 'other' && (
          <div className="flex flex-col items-center gap-3 text-center">
            <FileCode2 className="h-12 w-12 text-slate-500" />
            <div className="text-sm font-medium text-slate-200">
              {activeArtifact.filename}
            </div>
            <a
              href={downloadUrl}
              className="rounded-lg bg-orange-500 px-3 py-1.5 text-xs font-medium text-white hover:bg-orange-400"
            >
              Download Artifact
            </a>
          </div>
        )}
      </div>
    </div>
  );
}
