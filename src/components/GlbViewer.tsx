'use client';

import React, { useEffect, useState } from 'react';
import { RotateCw, Box } from 'lucide-react';

interface GlbViewerProps {
  src: string;
  exportedObjects?: string[];
}

export function GlbViewer({ src, exportedObjects = [] }: GlbViewerProps) {
  const [scriptReady, setScriptReady] = useState(false);
  const [autoRotate, setAutoRotate] = useState(true);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    if (customElements.get('model-viewer')) {
      setScriptReady(true);
      return;
    }

    const existing = document.getElementById('google-model-viewer-script');
    if (existing) {
      existing.addEventListener('load', () => setScriptReady(true));
      return;
    }

    const script = document.createElement('script');
    script.id = 'google-model-viewer-script';
    script.type = 'module';
    script.src =
      'https://ajax.googleapis.com/ajax/libs/model-viewer/4.0.0/model-viewer.min.js';
    script.onload = () => setScriptReady(true);
    document.head.appendChild(script);
  }, []);

  return (
    <div className="relative flex h-full w-full flex-col overflow-hidden rounded-xl border border-slate-800/80 bg-gradient-to-b from-[#111520] to-[#0a0c12]">
      {/* Viewer Toolbar */}
      <div className="flex items-center justify-between border-b border-slate-800/70 bg-slate-950/60 px-4 py-2 text-xs text-slate-400">
        <div className="flex items-center gap-2">
          <Box className="h-3.5 w-3.5 text-orange-400" />
          <span className="font-medium text-slate-200">glTF 2.0 (.glb) Orbit Preview</span>
          {exportedObjects.length > 0 && (
            <span className="rounded-full bg-slate-800/80 px-2 py-0.5 text-[11px] text-slate-300">
              {exportedObjects.length} mesh objects
            </span>
          )}
        </div>
        <button
          type="button"
          onClick={() => setAutoRotate((v) => !v)}
          className={`flex items-center gap-1.5 rounded-md border px-2.5 py-1 transition ${
            autoRotate
              ? 'border-orange-500/40 bg-orange-500/15 text-orange-300'
              : 'border-slate-700 bg-slate-900 text-slate-400 hover:text-slate-200'
          }`}
        >
          <RotateCw className="h-3 w-3" />
          Auto-Rotate
        </button>
      </div>

      {/* 3D Canvas */}
      <div className="relative flex-1">
        {scriptReady ? (
          React.createElement('model-viewer', {
            key: src,
            src,
            alt: 'AI Generated Blender 3D Model',
            'camera-controls': true,
            'touch-action': 'pan-y',
            ...(autoRotate ? { 'auto-rotate': true } : {}),
            'shadow-intensity': '1',
            exposure: '1.05',
            style: {
              width: '100%',
              height: '100%',
              backgroundColor: 'transparent',
            },
          })
        ) : (
          <div className="flex h-full items-center justify-center text-sm text-slate-400">
            Loading lightweight 3D viewer...
          </div>
        )}
      </div>

      <div className="border-t border-slate-800/60 bg-slate-950/60 px-4 py-1.5 text-[11px] text-slate-500">
        Left-drag to orbit • Scroll to zoom • Right-drag to pan
      </div>
    </div>
  );
}
