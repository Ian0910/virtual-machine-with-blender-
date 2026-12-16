'use client';

import React, { useRef } from 'react';
import {
  AtSign,
  Box,
  Download,
  Eye,
  FileCode2,
  Film,
  FolderOpen,
  Image as ImageIcon,
  Loader2,
  Music,
  RefreshCw,
  Upload,
} from 'lucide-react';
import type { WorkspaceFileEntry } from '@/lib/sandbox/types';

interface WorkspaceExplorerProps {
  sandboxId: string | null;
  files: WorkspaceFileEntry[];
  isUploading: boolean;
  onRefresh: () => void;
  onUploadFiles: (files: FileList | File[]) => void;
  onMentionFile: (entry: WorkspaceFileEntry) => void;
  onPreviewFile: (entry: WorkspaceFileEntry) => void;
}

function formatBytes(bytes: number): string {
  if (!bytes) return '0 B';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function FileIcon({ kind }: { kind: WorkspaceFileEntry['kind'] }) {
  switch (kind) {
    case 'image':
      return <ImageIcon className="h-4 w-4 text-sky-400" />;
    case 'video':
      return <Film className="h-4 w-4 text-violet-400" />;
    case 'audio':
      return <Music className="h-4 w-4 text-emerald-400" />;
    case '3d':
      return <Box className="h-4 w-4 text-orange-400" />;
    default:
      return <FileCode2 className="h-4 w-4 text-slate-400" />;
  }
}

const FOLDER_SECTIONS: Array<{
  key: WorkspaceFileEntry['folder'];
  title: string;
  subtitle: string;
}> = [
  {
    key: 'exports',
    title: '/workspace/exports',
    subtitle: 'Published versioned outputs (v1, v2, v3...)',
  },
  {
    key: 'uploads',
    title: '/workspace/uploads',
    subtitle: 'User-uploaded source images, videos, audio, and 3D assets',
  },
  {
    key: 'work',
    title: '/workspace/work',
    subtitle: 'Editable scripts, AI-generated layers, and intermediate renders',
  },
  {
    key: 'other',
    title: '/workspace',
    subtitle: 'Other workspace files',
  },
];

export function WorkspaceExplorer({
  sandboxId,
  files,
  isUploading,
  onRefresh,
  onUploadFiles,
  onMentionFile,
  onPreviewFile,
}: WorkspaceExplorerProps) {
  const inputRef = useRef<HTMLInputElement | null>(null);

  return (
    <div
      onDragOver={(e) => e.preventDefault()}
      onDrop={(e) => {
        e.preventDefault();
        if (e.dataTransfer.files?.length) {
          onUploadFiles(e.dataTransfer.files);
        }
      }}
      className="flex h-full w-full flex-col overflow-hidden rounded-xl border border-slate-800/90 bg-[#0d1018]"
    >
      <input
        ref={inputRef}
        type="file"
        multiple
        accept="image/*,video/*,audio/*,.glb,.gltf,.obj,.stl,.blend,.svg,.srt,.txt,.json"
        className="hidden"
        onChange={(e) => {
          if (e.target.files?.length) {
            onUploadFiles(e.target.files);
            e.target.value = '';
          }
        }}
      />

      {/* Toolbar */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-800/80 bg-[#0b0e15] px-4 py-2.5">
        <div className="flex items-center gap-2">
          <FolderOpen className="h-4 w-4 text-orange-400" />
          <span className="text-xs font-semibold text-slate-200">
            VM Workspace Files
          </span>
          <span className="rounded-full bg-slate-800 px-2 py-0.5 text-[10px] text-slate-400">
            {files.length} file{files.length === 1 ? '' : 's'}
          </span>
        </div>

        <div className="flex items-center gap-2">
          <button
            type="button"
            disabled={!sandboxId}
            onClick={onRefresh}
            className="flex items-center gap-1 rounded-lg border border-slate-800 bg-slate-900 px-2.5 py-1 text-[11px] text-slate-300 transition hover:border-slate-700 hover:text-white disabled:opacity-40"
          >
            <RefreshCw className="h-3 w-3" />
            Refresh
          </button>
          <button
            type="button"
            disabled={isUploading}
            onClick={() => inputRef.current?.click()}
            className="flex items-center gap-1.5 rounded-lg bg-orange-500 px-3 py-1 text-[11px] font-medium text-white transition hover:bg-orange-400 disabled:opacity-50"
          >
            {isUploading ? (
              <Loader2 className="h-3 w-3 animate-spin" />
            ) : (
              <Upload className="h-3 w-3" />
            )}
            Upload Media / 3D
          </button>
        </div>
      </div>

      {/* File Tree */}
      <div className="flex-1 space-y-5 overflow-y-auto p-4">
        {files.length === 0 ? (
          <div className="flex h-full flex-col items-center justify-center py-12 text-center">
            <FolderOpen className="mb-3 h-10 w-10 text-slate-600" />
            <div className="text-sm font-medium text-slate-300">
              No Files in /workspace Yet
            </div>
            <p className="mt-1 max-w-sm text-xs text-slate-500">
              Drag and drop photos, videos, audio tracks, SVGs, or 3D models here
              (or start prompting) so the AI agent can inspect, edit, and export
              refined deliverables.
            </p>
            <button
              type="button"
              onClick={() => inputRef.current?.click()}
              className="mt-4 flex items-center gap-1.5 rounded-lg border border-slate-700 bg-slate-900 px-3 py-1.5 text-xs font-medium text-slate-200 hover:border-orange-500/50 hover:text-orange-300"
            >
              <Upload className="h-3.5 w-3.5" />
              Upload Files to /workspace/uploads
            </button>
          </div>
        ) : (
          FOLDER_SECTIONS.map((section) => {
            const sectionFiles = files.filter((f) => f.folder === section.key);
            if (sectionFiles.length === 0) return null;

            return (
              <div key={section.key} className="space-y-2">
                <div className="flex items-baseline justify-between">
                  <span className="font-mono text-xs font-semibold text-slate-300">
                    {section.title}
                  </span>
                  <span className="text-[10px] text-slate-500">
                    {section.subtitle}
                  </span>
                </div>

                <div className="space-y-1.5">
                  {sectionFiles.map((entry) => {
                    const canPreview =
                      entry.kind === 'image' ||
                      entry.kind === 'video' ||
                      entry.kind === 'audio' ||
                      entry.name.toLowerCase().endsWith('.glb') ||
                      entry.name.toLowerCase().endsWith('.gltf');
                    const downloadHref = sandboxId
                      ? `/api/sandbox/${encodeURIComponent(sandboxId)}/files?path=${encodeURIComponent(entry.path)}&download=1`
                      : undefined;

                    return (
                      <div
                        key={entry.path}
                        className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-slate-800/90 bg-slate-900/50 px-3 py-2 text-xs transition hover:border-slate-700"
                      >
                        <div className="flex min-w-0 items-center gap-2.5">
                          <FileIcon kind={entry.kind} />
                          <div className="min-w-0">
                            <div className="truncate font-medium text-slate-200">
                              {entry.name}
                            </div>
                            <div className="truncate font-mono text-[10px] text-slate-500">
                              {entry.path} • {formatBytes(entry.sizeBytes)}
                            </div>
                          </div>
                        </div>

                        <div className="flex items-center gap-1.5">
                          <button
                            type="button"
                            onClick={() => onMentionFile(entry)}
                            title={`Insert @${entry.name} in prompt`}
                            className="flex items-center gap-1 rounded-md border border-slate-700/80 bg-slate-800/80 px-2 py-1 text-[10px] font-medium text-slate-300 transition hover:border-orange-500/50 hover:text-orange-300"
                          >
                            <AtSign className="h-3 w-3" />
                            Mention
                          </button>

                          {canPreview && sandboxId && (
                            <button
                              type="button"
                              onClick={() => onPreviewFile(entry)}
                              className="flex items-center gap-1 rounded-md border border-slate-700/80 bg-slate-800/80 px-2 py-1 text-[10px] font-medium text-slate-300 transition hover:border-sky-500/50 hover:text-sky-300"
                            >
                              <Eye className="h-3 w-3" />
                              Preview
                            </button>
                          )}

                          {downloadHref && (
                            <a
                              href={downloadHref}
                              className="flex items-center gap-1 rounded-md border border-slate-700/80 bg-slate-800/80 px-2 py-1 text-[10px] font-medium text-slate-300 transition hover:border-emerald-500/50 hover:text-emerald-300"
                            >
                              <Download className="h-3 w-3" />
                              Save
                            </a>
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>
            );
          })
        )}
      </div>
    </div>
  );
}
