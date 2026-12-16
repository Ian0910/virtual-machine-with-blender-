import { describe, expect, it, vi } from 'vitest';
import type { ModelMessage } from 'ai';

const { mockGenerateText, mockGenerateImage } = vi.hoisted(() => ({
  mockGenerateText: vi.fn(),
  mockGenerateImage: vi.fn(),
}));

vi.mock('ai', async (importOriginal) => {
  const actual = await importOriginal<typeof import('ai')>();
  return {
    ...actual,
    generateText: mockGenerateText,
    generateImage: mockGenerateImage,
  };
});

import {
  buildSystemPrompt,
  listAvailableSkills,
  loadBlenderSkillsPrompt,
  loadSkillByName,
  normalizeStudioMode,
} from '../src/lib/skills-loader';
import {
  buildWorkspaceStateSummary,
  pruneVisualHistory,
  resolveFileMentions,
} from '../src/lib/agent/runner';
import {
  ToolExecutionContext,
  agentToolDefinitions,
  executeAgentTool,
  readOnlyPlanToolDefinitions,
} from '../src/lib/agent/tools';
import {
  DEFAULT_MODEL_ID,
  getConfiguredImageModelId,
  getConfiguredPlannerQaModelId,
  getImageModelCandidates,
  isLanguageImageModelId,
} from '../src/lib/agent/gateway';
import { getConfiguredMcpServerSummary } from '../src/lib/mcp/manager';
import type { AgentStreamEvent } from '../src/lib/agent/events';
import {
  type CreativeSandbox,
  type WorkspaceFileEntry,
  normalizeWorkspacePath,
} from '../src/lib/sandbox/types';

function createMockSandbox(): CreativeSandbox {
  const files = new Map<string, Uint8Array>([
    ['/workspace/uploads/photo.png', new Uint8Array([137, 80, 78, 71])],
    ['/workspace/work/poster.png', new Uint8Array([137, 80, 78, 71, 1, 2])],
    ['/workspace/work/edit.py', Buffer.from('print("hello")', 'utf-8')],
  ]);

  const makeEntry = (p: string, data: Uint8Array): WorkspaceFileEntry => ({
    path: p,
    name: p.split('/').pop() || 'file',
    folder: p.startsWith('/workspace/uploads/')
      ? 'uploads'
      : p.startsWith('/workspace/work/')
      ? 'work'
      : p.startsWith('/workspace/exports/')
      ? 'exports'
      : 'other',
    sizeBytes: data.byteLength,
    mimeType: p.endsWith('.png')
      ? 'image/png'
      : p.endsWith('.mp4')
      ? 'video/mp4'
      : 'text/plain',
    kind: p.endsWith('.png')
      ? 'image'
      : p.endsWith('.mp4')
      ? 'video'
      : 'code',
    updatedAt: Date.now(),
  });

  return {
    id: 'sbx-test-123',
    provider: 'e2b',
    streamUrl: 'https://stream.example.test',
    ensureWorkspaceReady: vi.fn(async () => {}),
    ensureBlenderReady: vi.fn(async () => {}),
    isBlenderRunning: vi.fn(async () => false),
    ensureToolInstalled: vi.fn(async () => {}),
    execCommand: vi.fn(async (command: string) => ({
      exitCode: 0,
      stdout: `ran: ${command}`,
      stderr: '',
    })),
    listWorkspaceFiles: vi.fn(async () =>
      Array.from(files.entries()).map(([p, d]) => makeEntry(p, d))
    ),
    readWorkspaceFile: vi.fn(async (p: string) => {
      const found = files.get(p);
      if (!found) throw new Error(`File not found: ${p}`);
      return found;
    }),
    writeWorkspaceFile: vi.fn(async (p: string, data: Uint8Array | string) => {
      const bytes =
        typeof data === 'string' ? Buffer.from(data, 'utf-8') : data;
      files.set(p, bytes);
      return makeEntry(p, bytes);
    }),
    inspectMedia: vi.fn(async (p: string) => ({
      path: p,
      kind: p.endsWith('.mp4') ? ('video' as const) : ('image' as const),
      mimeType: p.endsWith('.mp4') ? 'video/mp4' : 'image/png',
      sizeBytes: 2048,
      metadata: p.endsWith('.mp4')
        ? { width: 1280, height: 720, duration_sec: 4.5, fps: 24, has_audio: true }
        : { width: 1024, height: 768, has_alpha: true },
      previewImageBase64: Buffer.from('fake-preview-png').toString('base64'),
      previewLabel: `Preview (${p.split('/').pop()})`,
    })),
    openDesktopApp: vi.fn(async (app, target) =>
      `Launched ${app}${target ? ` with ${target}` : ''}`
    ),
    desktopScreenshot: vi.fn(async () => Buffer.from('fake-desktop-png')),
    mouseAction: vi.fn(async (p) => `Clicked ${p.action} at (${p.x}, ${p.y})`),
    keyboardAction: vi.fn(async (p) => `Key ${p.mode}: ${p.value}`),
    callBlenderMcp: vi.fn(async (command: string) => {
      if (command === 'get_scene_info') {
        return { objects_count: 3, objects: [] } as unknown;
      }
      if (command === 'execute_code') {
        return { stdout: 'built tower', stderr: '', objects_count: 4 } as unknown;
      }
      if (command === 'get_viewport_screenshot') {
        return {
          filepath: '/tmp/exports/viewport.png',
          width: 800,
          height: 600,
          view_angle: 'iso',
          image_base64: Buffer.from('fake-viewport-png').toString('base64'),
        } as unknown;
      }
      if (command === 'render_animation') {
        return {
          output_path: '/workspace/work/turntable.mp4',
          size_bytes: 512000,
          width: 960,
          height: 540,
          fps: 24,
          frames: 96,
          mode: 'turntable',
          transparent_bg: false,
        } as unknown;
      }
      if (command === 'export_files') {
        return {
          glb_path: '/workspace/exports/v1_model.glb',
          glb_size_bytes: 24576,
          blend_path: '/workspace/exports/v1_model.blend',
          blend_size_bytes: 98304,
          exported_objects: ['lighthouse_tower', 'lantern_dome'],
        } as unknown;
      }
      return {} as unknown;
    }) as CreativeSandbox['callBlenderMcp'],
    readExportedFile: vi.fn(async () => new Uint8Array([1, 2, 3, 4])),
    kill: vi.fn(async () => {}),
  };
}

describe('Dynamic Skills Catalog & System Prompt', () => {
  it('discovers all creative & Blender SKILL.md modules and loads them on demand', () => {
    const skills = listAvailableSkills();
    const names = skills.map((s) => s.name);
    expect(names).toContain('image-editing-compositing');
    expect(names).toContain('video-editing-ffmpeg');
    expect(names).toContain('remotion-motion-graphics');
    expect(names).toContain('blender-animation-vfx');
    expect(names).toContain('workspace-agent-refinement');
    expect(names).toContain('blender-spatial-assembly');

    const videoSkill = loadSkillByName('video-editing-ffmpeg');
    expect(videoSkill).toContain('libx264');
    expect(videoSkill).not.toContain('name: video-editing-ffmpeg');

    const legacySkills = loadBlenderSkillsPrompt('standard');
    expect(legacySkills).toContain('Blender Spatial Assembly');
    expect(legacySkills).toContain('Principled BSDF');

    const sysPrompt = buildSystemPrompt('deep');
    expect(sysPrompt).toContain('Creative VM Studio AI');
    expect(sysPrompt).toContain('<available_skills>');
    expect(sysPrompt).toContain('image-editing-compositing');
    expect(sysPrompt).toContain('video-editing-ffmpeg');

    expect(normalizeStudioMode('complex')).toBe('deep');
    expect(normalizeStudioMode('standard')).toBe('fast');
    expect(normalizeStudioMode('plan')).toBe('plan');
  });

  it('defaults planner/QA model to deepseek/deepseek-v4.1-flash-1214 and preserves image model fallbacks', () => {
    expect(DEFAULT_MODEL_ID).toBe('deepseek/deepseek-v4.1-flash-1214');
    expect(getConfiguredPlannerQaModelId()).toBe('deepseek/deepseek-v4.1-flash-1214');
    expect(getConfiguredImageModelId()).toBe('google/gemini-3.1-flash-image');
    expect(getImageModelCandidates()).toEqual([
      'google/gemini-3.1-flash-image',
      'google/gemini-2.5-flash-image',
      'microsoft/mai-image-2.7',
      'spacexai/grok-imagine-image-2.0',
    ]);
    expect(isLanguageImageModelId('google/gemini-3.1-flash-image')).toBe(true);
    expect(isLanguageImageModelId('microsoft/mai-image-2.7')).toBe(false);
    expect(agentToolDefinitions.vm_bash).toBeDefined();
    expect(agentToolDefinitions.vm_inspect_media).toBeDefined();
    expect(agentToolDefinitions.vm_extract_image_layers).toBeDefined();
    expect(agentToolDefinitions.vm_export_artifact).toBeDefined();
    expect(agentToolDefinitions.ai_generate_image).toBeDefined();
    expect(agentToolDefinitions.blender_render_animation).toBeDefined();
  });

  it('restricts Plan-First mode strictly to read-only inspection and question tools', () => {
    expect(readOnlyPlanToolDefinitions.load_skill).toBeDefined();
    expect(readOnlyPlanToolDefinitions.vm_inspect_media).toBeDefined();
    expect(readOnlyPlanToolDefinitions.vm_web_search).toBeDefined();
    expect(readOnlyPlanToolDefinitions.vm_web_fetch).toBeDefined();
    expect(readOnlyPlanToolDefinitions.ask_user_question).toBeDefined();
    expect(readOnlyPlanToolDefinitions.vm_bash).toBeUndefined();
    expect(readOnlyPlanToolDefinitions.vm_write_file).toBeUndefined();
    expect(readOnlyPlanToolDefinitions.blender_execute_code).toBeUndefined();
  });
});

describe('Workspace Path Guard, Mentions & Context Pruning', () => {
  it('normalizes relative workspace paths and rejects path traversal outside /workspace or /tmp', () => {
    expect(normalizeWorkspacePath('work/out.png')).toBe('/workspace/work/out.png');
    expect(normalizeWorkspacePath('/workspace/uploads/../work/a.mp4')).toBe('/workspace/work/a.mp4');
    expect(() => normalizeWorkspacePath('/etc/passwd')).toThrow();
    expect(() => normalizeWorkspacePath('/workspace/../../etc/shadow')).toThrow();
  });

  it('resolves @filename mentions and builds concise <workspace_state> blocks', () => {
    const mockFiles: WorkspaceFileEntry[] = [
      {
        path: '/workspace/uploads/clip.mp4',
        name: 'clip.mp4',
        folder: 'uploads',
        sizeBytes: 102400,
        mimeType: 'video/mp4',
        kind: 'video',
        updatedAt: 1000,
      },
    ];
    const resolved = resolveFileMentions('Trim @clip.mp4 to 5 seconds and add subtitles', mockFiles);
    expect(resolved).toHaveLength(1);
    expect(resolved[0].path).toBe('/workspace/uploads/clip.mp4');

    const summary = buildWorkspaceStateSummary({
      files: mockFiles,
      mentionedFiles: resolved,
      blenderRunning: false,
    });
    expect(summary).toContain('<workspace_state>');
    expect(summary).toContain('@clip.mp4 -> /workspace/uploads/clip.mp4');
    expect(summary).toContain('Blender 4.2 is standing by');
  });

  it('retains full images only for the N most recent visual observations', () => {
    const makeVisualMsg = (idx: number): ModelMessage => ({
      role: 'user',
      content: [
        { type: 'text', text: `[Visual Observation] Shot #${idx}` },
        { type: 'image', image: `base64-data-${idx}`, mediaType: 'image/png' },
      ],
    });

    const messages: ModelMessage[] = [
      { role: 'user', content: 'Edit photo' },
      makeVisualMsg(1),
      makeVisualMsg(2),
      makeVisualMsg(3),
      makeVisualMsg(4),
    ];

    const pruned = pruneVisualHistory(messages, 2);
    expect(pruned).toHaveLength(5);
    expect(typeof pruned[1].content).toBe('string');
    expect(typeof pruned[2].content).toBe('string');
    expect(Array.isArray(pruned[3].content)).toBe(true);
    expect(Array.isArray(pruned[4].content)).toBe(true);
  });
});

describe('Creative VM Tool Executor (Image, Video, 3D, Skills, Checklist)', () => {
  it('executes shell, file, media inspection, checklist, versioned export, and Blender tools', async () => {
    const events: AgentStreamEvent[] = [];
    const sandbox = createMockSandbox();
    const ctx: ToolExecutionContext = {
      step: 1,
      sandbox,
      emit: (e) => events.push(e),
      hasModifiedScene: false,
      hasExportedFiles: false,
      nextArtifactVersion: 1,
      exportedArtifacts: [],
    };

    const skillOut = await executeAgentTool(
      'load_skill',
      { skill_name: 'image-editing-compositing' },
      ctx
    );
    expect(skillOut.isError).toBeUndefined();
    expect(skillOut.modelTextResult).toContain('Pillow');

    const todoOut = await executeAgentTool(
      'update_todo_plan',
      {
        steps: [
          { id: '1', title: 'Inspect photo', status: 'done' },
          { id: '2', title: 'Grade and export', status: 'in_progress' },
        ],
      },
      ctx
    );
    expect(todoOut.uiSummary).toContain('1/2 done');
    expect(events.some((e) => e.type === 'todo_updated')).toBe(true);

    const bashOut = await executeAgentTool(
      'vm_bash',
      { command: 'ffmpeg -version', description: 'Check ffmpeg' },
      ctx
    );
    expect(bashOut.isError).toBe(false);
    expect(bashOut.modelTextResult).toContain('ran: ffmpeg -version');

    const inspectOut = await executeAgentTool(
      'vm_inspect_media',
      { path: '/workspace/work/poster.png' },
      ctx
    );
    expect(inspectOut.capturedImage?.source).toBe('media');

    const exportV1 = await executeAgentTool(
      'vm_export_artifact',
      {
        source_path: '/workspace/work/poster.png',
        filename: 'poster.png',
        label: 'Poster v1',
        compare_before_path: '/workspace/uploads/photo.png',
      },
      ctx
    );
    expect(exportV1.isError).toBeUndefined();
    expect(exportV1.uiSummary).toContain('v1_poster.png');
    expect(ctx.exportedArtifacts?.[0]?.compareBeforePath).toBe('/workspace/uploads/photo.png');
    expect(ctx.nextArtifactVersion).toBe(2);

    const animOut = await executeAgentTool(
      'blender_render_animation',
      { mode: 'turntable', output_path: '/workspace/work/turntable.mp4' },
      ctx
    );
    expect(animOut.isError).toBeUndefined();
    expect(animOut.uiSummary).toContain('96-frame turntable');

    const blenderExport = await executeAgentTool(
      'blender_export_files',
      { include_lights_cameras: false },
      ctx
    );
    expect(blenderExport.uiSummary).toContain('model.glb');
    expect(events.some((e) => e.type === 'export_ready')).toBe(true);
    expect(events.filter((e) => e.type === 'artifact_exported')).toHaveLength(2);
  });

  it('generates and saves AI images directly into /workspace/work/ with automatic ZDR fallback', async () => {
    const prevKey = process.env.AI_GATEWAY_API_KEY;
    process.env.AI_GATEWAY_API_KEY = 'test-gateway-key';
    mockGenerateText.mockReset();
    mockGenerateImage.mockReset();

    try {
      const events: AgentStreamEvent[] = [];
      const sandbox = createMockSandbox();
      const ctx: ToolExecutionContext = {
        step: 2,
        sandbox,
        emit: (e) => events.push(e),
        hasModifiedScene: false,
        hasExportedFiles: false,
      };

      mockGenerateText.mockResolvedValueOnce({
        files: [
          {
            base64: Buffer.from('fake-ai-bg').toString('base64'),
            mediaType: 'image/png',
          },
        ],
      });

      const genOut = await executeAgentTool(
        'ai_generate_image',
        {
          prompt: 'Cyberpunk neon alley at dusk',
          output_path: '/workspace/work/bg_neon.png',
          input_paths: ['/workspace/uploads/photo.png'],
          aspect_ratio: '16:9',
        },
        ctx
      );

      expect(genOut.isError).toBeUndefined();
      expect(genOut.uiSummary).toContain('bg_neon.png');
      expect(sandbox.writeWorkspaceFile).toHaveBeenCalledWith(
        '/workspace/work/bg_neon.png',
        expect.any(Buffer)
      );

      // Verify fallback across image models on failure
      mockGenerateText
        .mockRejectedValueOnce(new Error('Primary transient error'))
        .mockRejectedValueOnce(new Error('Secondary transient error'));
      mockGenerateImage.mockResolvedValueOnce({
        image: {
          base64: Buffer.from('fallback-img').toString('base64'),
          mediaType: 'image/png',
        },
      });

      const fallbackOut = await executeAgentTool(
        'ai_generate_image',
        {
          prompt: 'Minimal studio gradient',
          output_path: '/workspace/work/bg_studio.png',
        },
        ctx
      );
      expect(fallbackOut.isError).toBeUndefined();
      expect(fallbackOut.uiSummary).toContain('microsoft/mai-image-2.7');
    } finally {
      if (prevKey === undefined) delete process.env.AI_GATEWAY_API_KEY;
      else process.env.AI_GATEWAY_API_KEY = prevKey;
    }
  });

  it('parses configured MCP servers from MCP_SERVERS_JSON cleanly', () => {
    const prev = process.env.MCP_SERVERS_JSON;
    process.env.MCP_SERVERS_JSON = JSON.stringify({
      'custom-media': { transport: 'http', url: 'http://localhost:9001/mcp' },
    });
    try {
      const summary = getConfiguredMcpServerSummary();
      expect(summary.some((s) => s.name === 'custom-media' && s.transport === 'http')).toBe(
        true
      );
    } finally {
      if (prev === undefined) delete process.env.MCP_SERVERS_JSON;
      else process.env.MCP_SERVERS_JSON = prev;
    }
  });
});
