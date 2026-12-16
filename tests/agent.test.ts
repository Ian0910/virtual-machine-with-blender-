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

import { buildSystemPrompt, loadBlenderSkillsPrompt } from '../src/lib/skills-loader';
import { pruneVisualHistory } from '../src/lib/agent/runner';
import {
  ToolExecutionContext,
  agentToolDefinitions,
  executeAgentTool,
} from '../src/lib/agent/tools';
import {
  getConfiguredImageModelId,
  getConfiguredPlannerQaModelId,
  getImageModelCandidates,
  isLanguageImageModelId,
} from '../src/lib/agent/gateway';
import type { AgentStreamEvent } from '../src/lib/agent/events';
import type { BlenderSandbox } from '../src/lib/sandbox/types';

function createMockSandbox(): BlenderSandbox {
  return {
    id: 'sbx-test-123',
    provider: 'e2b',
    streamUrl: 'https://stream.example.test',
    ensureBlenderReady: vi.fn(async () => {}),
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
      if (command === 'export_files') {
        return {
          glb_path: '/tmp/exports/model.glb',
          glb_size_bytes: 24576,
          blend_path: '/tmp/exports/model.blend',
          blend_size_bytes: 98304,
          exported_objects: ['lighthouse_tower', 'lantern_dome'],
        } as unknown;
      }
      return {} as unknown;
    }) as BlenderSandbox['callBlenderMcp'],
    runOpenCode: vi.fn(async () => ({
      exitCode: 0,
      output: 'Built Part_Test in Blender scene.',
      stderr: '',
    })),
    readExportedFile: vi.fn(async () => new Uint8Array([1, 2, 3, 4])),
    kill: vi.fn(async () => {}),
  };
}

describe('Blender Skills Loader', () => {
  it('loads all three SKILL.md modules and strips YAML frontmatter', () => {
    const skills = loadBlenderSkillsPrompt('standard');
    expect(skills).toContain('Blender Spatial Assembly');
    expect(skills).toContain('Principled BSDF');
    expect(skills).toContain('Blender 3.0.1 Image Colorspace Compatibility');
    expect(skills).toContain('Hybrid Computer Use + Blender MCP');
    expect(skills).not.toContain('name: blender-spatial-assembly');

    const complexSkills = loadBlenderSkillsPrompt('complex');
    expect(complexSkills).toContain('Complex Mode: Plan → Parallel Component Builds');
    expect(complexSkills).toContain('google/gemini-3.1-flash-image');

    const sysPrompt = buildSystemPrompt('complex');
    expect(sysPrompt).toContain('BlenderBuilder AI');
    expect(sysPrompt).toContain('00_Main_Framework');
    expect(sysPrompt).toContain('generate_component_turnaround');
    expect(getConfiguredImageModelId()).toBe('google/gemini-3.1-flash-image');
    expect(getImageModelCandidates()).toEqual([
      'google/gemini-3.1-flash-image',
      'google/gemini-2.5-flash-image',
      'microsoft/mai-image-2.7',
      'spacexai/grok-imagine-image-2.0',
    ]);
    expect(isLanguageImageModelId('google/gemini-3.1-flash-image')).toBe(true);
    expect(isLanguageImageModelId('google/gemini-2.5-flash-image')).toBe(true);
    expect(isLanguageImageModelId('microsoft/mai-image-2.7')).toBe(false);
    expect(isLanguageImageModelId('spacexai/grok-imagine-image-2.0')).toBe(false);
    expect(getConfiguredPlannerQaModelId()).toBe('openai/gpt-6.3-astra');
    expect(agentToolDefinitions.generate_component_turnaround).toBeDefined();
  });
});

describe('Rolling Multimodal Visual Context Pruner', () => {
  it('retains full images only for the N most recent visual observations', () => {
    const makeVisualMsg = (idx: number): ModelMessage => ({
      role: 'user',
      content: [
        { type: 'text', text: `[Visual Observation] Shot #${idx}` },
        { type: 'image', image: `base64-data-${idx}`, mediaType: 'image/png' },
      ],
    });

    const messages: ModelMessage[] = [
      { role: 'user', content: 'Build a lighthouse' },
      makeVisualMsg(1),
      makeVisualMsg(2),
      makeVisualMsg(3),
      makeVisualMsg(4),
    ];

    const pruned = pruneVisualHistory(messages, 2);
    expect(pruned).toHaveLength(5);

    // Shot #1 and Shot #2 should be collapsed to lightweight strings
    expect(typeof pruned[1].content).toBe('string');
    expect(String(pruned[1].content)).toContain('Earlier screenshot omitted');
    expect(typeof pruned[2].content).toBe('string');

    // Shot #3 and Shot #4 should retain multimodal image arrays
    expect(Array.isArray(pruned[3].content)).toBe(true);
    expect(Array.isArray(pruned[4].content)).toBe(true);
  });
});

describe('Hybrid Computer Use + Blender MCP Tool Executor', () => {
  it('executes modeling code, captures screenshots, performs GUI actions, and emits export_ready', async () => {
    const events: AgentStreamEvent[] = [];
    const sandbox = createMockSandbox();
    const ctx: ToolExecutionContext = {
      step: 1,
      sandbox,
      emit: (e) => events.push(e),
      hasModifiedScene: false,
      hasExportedFiles: false,
    };

    const execOut = await executeAgentTool(
      'blender_execute_code',
      { description: 'Build tower mesh', code: 'import bpy' },
      ctx
    );
    expect(execOut.isError).toBeUndefined();
    expect(ctx.hasModifiedScene).toBe(true);

    const shotOut = await executeAgentTool(
      'blender_viewport_screenshot',
      { view_angle: 'iso', auto_frame: true },
      ctx
    );
    expect(shotOut.capturedImage?.source).toBe('viewport');
    expect(events.some((e) => e.type === 'screenshot')).toBe(true);

    const mouseOut = await executeAgentTool(
      'computer_mouse_action',
      { action: 'left_click', x: 500, y: 300 },
      ctx
    );
    expect(mouseOut.uiSummary).toContain('(500, 300)');

    const exportOut = await executeAgentTool(
      'blender_export_files',
      { include_lights_cameras: false },
      ctx
    );
    expect(ctx.hasExportedFiles).toBe(true);
    expect(exportOut.uiSummary).toContain('model.glb');
    expect(events.some((e) => e.type === 'export_ready')).toBe(true);
  });

  it('generates turnaround sheets via multimodal generateText and falls back across ZDR image models', async () => {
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
        referenceImages: [
          {
            base64: Buffer.from('fake-ref').toString('base64'),
            mediaType: 'image/png',
          },
        ],
        emit: (e) => events.push(e),
        hasModifiedScene: false,
        hasExportedFiles: false,
      };

      // Primary language-image model succeeds
      mockGenerateText.mockResolvedValueOnce({
        files: [
          {
            base64: 'ZmFrZS1nZW1pbmktdHVybmFyb3VuZA==',
            mediaType: 'image/jpeg',
          },
        ],
      });

      const primaryOut = await executeAgentTool(
        'generate_component_turnaround',
        {
          component_name: 'Part_Turret',
          visual_description: 'Rotating armored turret with twin optics',
        },
        ctx
      );

      expect(primaryOut.isError).toBeUndefined();
      expect(primaryOut.uiSummary).toContain('google/gemini-3.1-flash-image');
      expect(primaryOut.capturedImage?.mediaType).toBe('image/jpeg');
      expect(mockGenerateText).toHaveBeenCalledTimes(1);

      // Both Gemini language-image models fail -> automatic fallback to microsoft/mai-image-2.7 via generateImage
      mockGenerateText
        .mockRejectedValueOnce(new Error('Primary ZDR/transient error'))
        .mockRejectedValueOnce(new Error('Secondary transient error'));
      mockGenerateImage.mockResolvedValueOnce({
        image: {
          base64: 'ZmFrZS1tYWktdHVybmFyb3VuZA==',
          mediaType: 'image/png',
        },
      });

      const fallbackOut = await executeAgentTool(
        'generate_component_turnaround',
        {
          component_name: 'Part_Chassis',
          visual_description: 'Tracked lower chassis',
        },
        ctx
      );

      expect(fallbackOut.isError).toBeUndefined();
      expect(fallbackOut.uiSummary).toContain('microsoft/mai-image-2.7');
      expect(fallbackOut.capturedImage?.mediaType).toBe('image/png');
      expect(mockGenerateImage).toHaveBeenCalledTimes(1);
    } finally {
      if (prevKey === undefined) {
        delete process.env.AI_GATEWAY_API_KEY;
      } else {
        process.env.AI_GATEWAY_API_KEY = prevKey;
      }
    }
  });
});
