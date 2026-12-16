import path from 'node:path';
import { generateImage, generateText, tool, type ToolSet } from 'ai';
import { z } from 'zod';
import {
  BlenderAnimationResult,
  BlenderExportResult,
  BlenderViewportScreenshotResult,
  CreativeSandbox,
  DesktopAppName,
  classifyMediaKind,
  guessMimeType,
  normalizeWorkspacePath,
} from '@/lib/sandbox';
import type { ActiveMcpSession } from '@/lib/mcp/manager';
import { listAvailableSkills, loadSkillByName } from '@/lib/skills-loader';
import {
  AgentStreamEvent,
  ExportedArtifact,
  ReferenceImageInput,
  TodoStepItem,
} from './events';
import {
  getGatewayImageModel,
  getGatewayLanguageImageModel,
  getImageModelCandidates,
  isLanguageImageModelId,
} from './gateway';
import { fetchWebText, performWebSearch } from './web-search';

export interface SubAgentTaskSpec {
  name: string;
  instructions: string;
  role?: string;
}

export const agentToolDefinitions = {
  // =========================================================================
  // 1. Dynamic Skills, Planning Checklist, User Questions & Sub-Agents
  // =========================================================================
  load_skill: tool({
    description:
      'Load the full workflow instructions (SKILL.md) for a specialized domain skill listed in <available_skills> (e.g. "image-editing-compositing", "video-editing-ffmpeg", "blender-spatial-assembly", "blender-procedural-materials", "blender-animation-vfx").',
    inputSchema: z.object({
      skill_name: z.string().describe('Exact name of the skill to load'),
    }),
  }),

  update_todo_plan: tool({
    description:
      'Update the live task checklist shown to the user in the Studio UI. Always send the full ordered list of steps.',
    inputSchema: z.object({
      steps: z
        .array(
          z.object({
            id: z.string().describe('Short unique step id, e.g. "1"'),
            title: z.string().describe('Short imperative title (2-8 words)'),
            status: z.enum(['pending', 'in_progress', 'done']),
          })
        )
        .min(1)
        .max(10),
    }),
  }),

  ask_user_question: tool({
    description:
      'Ask the user a structured clarifying question with clickable options when a creative choice is genuinely ambiguous. Pauses the turn so the user can advise before you proceed.',
    inputSchema: z.object({
      question: z.string().describe('Clear, concise question for the user'),
      options: z
        .array(z.string())
        .min(2)
        .max(4)
        .describe('2-4 concrete options (list your recommended choice first)'),
      recommended_index: z
        .number()
        .int()
        .min(0)
        .default(0)
        .describe('0-based index of your recommended option'),
    }),
  }),

  delegate_subagents: tool({
    description:
      'Spawn 1-5 parallel deepseek/deepseek-v4.1-flash-1214 sub-agents to build independent 3D components (each in its own Blender collection) or process independent media assets in /workspace/work/ concurrently.',
    inputSchema: z.object({
      tasks: z
        .array(
          z.object({
            name: z.string().describe('Short task/component name, e.g. "Part_Wheel" or "Clip_Intro"'),
            role: z.string().optional().describe('Optional specialization role'),
            instructions: z
              .string()
              .describe('Self-contained instructions, file paths or anchor coordinates, and expected output'),
          })
        )
        .min(1)
        .max(5),
    }),
  }),

  // =========================================================================
  // 2. Universal VM Shell, Filesystem, Multimodal Inspector & Artifact Export
  // =========================================================================
  vm_bash: tool({
    description:
      'Run a shell command inside the isolated Linux VM (/workspace by default). Use for ffmpeg, ffprobe, ImageMagick (convert/magick), Inkscape CLI, GIMP batch (-i -b), rsvg-convert, sox, and Python scripts (Pillow, OpenCV, MoviePy, rembg, trimesh).',
    inputSchema: z.object({
      command: z.string().describe('Shell command to execute via bash -lc'),
      cwd: z
        .string()
        .optional()
        .describe('Working directory inside /workspace or /tmp (defaults to /workspace)'),
      description: z
        .string()
        .optional()
        .describe('Short 1-line description of what this command accomplishes'),
      timeout_ms: z
        .number()
        .int()
        .min(5000)
        .max(300000)
        .optional()
        .describe('Timeout in milliseconds (default 120000)'),
    }),
  }),

  vm_list_files: tool({
    description:
      'List all files currently in /workspace (uploads/, work/, exports/) with paths, media kinds, sizes, and MIME types.',
    inputSchema: z.object({}),
  }),

  vm_read_file: tool({
    description:
      'Read a UTF-8 text/code/SVG/JSON file from /workspace or /tmp (up to 32KB) so you can inspect or refine existing scripts non-destructively.',
    inputSchema: z.object({
      path: z.string().describe('File path inside /workspace or /tmp'),
    }),
  }),

  vm_write_file: tool({
    description:
      'Write a UTF-8 text file (Python script, SVG graphic, FFmpeg filter script, subtitles .srt, etc.) into /workspace/work/ or /workspace.',
    inputSchema: z.object({
      path: z.string().describe('Destination path inside /workspace/work/ or /workspace'),
      content: z.string().describe('Full file content to write'),
    }),
  }),

  vm_inspect_media: tool({
    description:
      'Inspect any image, SVG, video, audio, or 3D file inside /workspace. Returns structured metadata (resolution, duration, fps, codecs, alpha, bounding box) AND attaches a visual preview (normalized PNG, 2x3 video keyframe contact sheet, or audio waveform) for your visual verification.',
    inputSchema: z.object({
      path: z.string().describe('Path to the media file inside /workspace or /tmp'),
    }),
  }),

  vm_extract_image_layers: tool({
    description:
      'Extract usable creative layers from an image in /workspace instead of showing the raw image flat: outputs (1) foreground.png transparent RGBA subject cutout (rembg), (2) background.png seamlessly inpainted background (OpenCV) for true 2.5D parallax depth motion, (3) top 5 dominant hex palette colors, and (4) normalized subject bounding box.',
    inputSchema: z.object({
      input_path: z
        .string()
        .describe('Source image path inside /workspace (e.g. "/workspace/uploads/photo.png" or "/workspace/work/ref.png")'),
      output_dir: z
        .string()
        .default('/workspace/work/extracted_layers')
        .describe('Destination folder inside /workspace/work/ for foreground.png and background.png'),
    }),
  }),

  vm_export_artifact: tool({
    description:
      'Publish a finished image, SVG, video (.mp4/.webm), audio, or 3D file to /workspace/exports/ as a versioned deliverable (v1, v2, v3...) so it appears immediately in the user Output Preview Stage with download & Before/After comparison.',
    inputSchema: z.object({
      source_path: z
        .string()
        .describe('Path of the verified file to publish (e.g. "/workspace/work/poster_final.png")'),
      filename: z
        .string()
        .optional()
        .describe('Clean output filename with extension (e.g. "poster.png", "reel.mp4")'),
      label: z
        .string()
        .describe('Short human-friendly title for this version (e.g. "Warm Sunset Grade + Title")'),
      compare_before_path: z
        .string()
        .optional()
        .describe('Optional path to original upload or previous version for Before/After comparison slider'),
    }),
  }),

  // =========================================================================
  // 3. AI Generative Image & Editing (Vercel AI Gateway -> /workspace)
  // =========================================================================
  ai_generate_image: tool({
    description:
      'OPTIONAL fallback image generator via Vercel AI Gateway. Prefer searching and fetching real images from the internet first (vm_web_search + vm_web_fetch) or creating visuals in code/Blender/SVG; only call ai_generate_image when you genuinely think AI generation is needed. Saves output directly into /workspace/work/.',
    inputSchema: z.object({
      prompt: z.string().describe('Detailed visual generation or editing prompt'),
      output_path: z
        .string()
        .default('/workspace/work/ai_generated.png')
        .describe('Where to save the generated image inside /workspace/work/'),
      input_paths: z
        .array(z.string())
        .optional()
        .describe('Optional /workspace image paths to pass as visual conditioning/editing inputs'),
      use_user_reference_images: z
        .boolean()
        .default(false)
        .describe('Also include inline reference images attached in the user prompt'),
      aspect_ratio: z
        .enum(['1:1', '16:9', '9:16', '4:3', '3:4', '3:2', '2:3'])
        .default('16:9')
        .describe('Output aspect ratio'),
      label: z
        .string()
        .optional()
        .describe('Short label for the generated image preview'),
    }),
  }),

  generate_component_turnaround: tool({
    description:
      'Generate a 16:9 multi-view orthographic turnaround sheet (Front, Side, Back, 3/4 view) for a specific 3D component from user reference images and save it into /workspace/work/.',
    inputSchema: z.object({
      component_name: z
        .string()
        .describe('Short component identifier, e.g. "Main_Chassis", "Part_Turret"'),
      visual_description: z
        .string()
        .describe('Detailed description of this isolated component, its structure, colors, and materials'),
      views: z
        .string()
        .default('Front orthographic view, Side profile view, Back view, and 3/4 isometric view')
        .describe('Which views to pack into the single turnaround sheet image'),
      use_user_reference_image: z
        .boolean()
        .default(true)
        .describe('Pass the user uploaded reference image(s) as visual conditioning into the image model'),
    }),
  }),

  // =========================================================================
  // 4. Blender 3D MCP & Animation Tools
  // =========================================================================
  blender_get_scene_info: tool({
    description:
      'Inspect the current Blender scene, returning all objects with their world-space bounding boxes (bbox_min, bbox_max, dimensions), materials, active camera, and combined geometry bounds. Automatically starts Blender if not yet running.',
    inputSchema: z.object({}),
  }),

  blender_get_object_info: tool({
    description:
      'Get detailed mesh, modifier, transform, world-space bounding box, and PBR material info for a specific named object in Blender.',
    inputSchema: z.object({
      name: z.string().describe('Exact name of the Blender object to inspect'),
    }),
  }),

  blender_execute_code: tool({
    description:
      'Execute Python code (`bpy`, `bmesh`, `mathutils`, `math` are pre-imported) directly on Blender main UI thread inside the virtual machine. Immediately updates the live 3D viewport.',
    inputSchema: z.object({
      description: z
        .string()
        .describe('Short 1-line summary of what this Python modeling step builds or modifies'),
      code: z
        .string()
        .describe('Valid Blender Python script using bpy / bmesh / mathutils'),
    }),
  }),

  blender_viewport_screenshot: tool({
    description:
      'Render an 800x600 3D viewport snapshot from a chosen angle and attach the image for visual verification. Use render_mode="workbench" for fast geometry/alignment checks, and render_mode="eevee" (or "cycles") for lit renders.',
    inputSchema: z.object({
      view_angle: z
        .enum(['iso', 'front', 'back', 'left', 'right', 'top'])
        .default('iso')
        .describe('Camera viewing angle around the model bounding box'),
      auto_frame: z
        .boolean()
        .default(true)
        .describe('Automatically frame all visible geometry in view'),
      render_mode: z
        .enum(['workbench', 'eevee', 'cycles'])
        .default('workbench')
        .describe('Use "workbench" for fast checks, "eevee" for real shadows/lighting, or "cycles" for raytracing'),
    }),
  }),

  blender_render_animation: tool({
    description:
      'Render either a 360-degree turntable or the active keyframed timeline in Blender to an H.264 .mp4 (or alpha .webm when transparent_bg=true) inside /workspace/work/ for preview or FFmpeg video compositing.',
    inputSchema: z.object({
      mode: z
        .enum(['turntable', 'timeline'])
        .default('turntable')
        .describe('"turntable" orbits camera 360 degrees around the model; "timeline" renders keyframed animation'),
      output_path: z
        .string()
        .default('/workspace/work/blender_render.mp4')
        .describe('Output video path inside /workspace/work/'),
      duration_sec: z.number().min(1).max(15).default(4).describe('Duration in seconds (turntable mode)'),
      fps: z.number().int().min(8).max(60).default(24),
      width: z.number().int().min(320).max(1920).default(960),
      height: z.number().int().min(240).max(1080).default(540),
      render_mode: z.enum(['workbench', 'eevee', 'cycles']).default('eevee'),
      transparent_bg: z
        .boolean()
        .default(false)
        .describe('Enable transparent alpha background (use .webm output for compositing over video)'),
      frame_start: z.number().int().optional(),
      frame_end: z.number().int().optional(),
    }),
  }),

  blender_export_files: tool({
    description:
      'Save and export the finished 3D scene to versioned .glb (glTF 2.0 binary with modifiers applied) and .blend files in /workspace/exports/ (and /tmp/exports/model.glb) so the user can inspect in the 3D viewer and download them.',
    inputSchema: z.object({
      include_lights_cameras: z
        .boolean()
        .default(false)
        .describe('Keep false so .glb contains tightly framed 3D model geometry while .blend keeps full lights & cameras'),
      label: z
        .string()
        .optional()
        .describe('Short version label (e.g. "3D Robot v1")'),
    }),
  }),

  // =========================================================================
  // 5. Desktop GUI Applications & X11 Computer Use
  // =========================================================================
  desktop_open_app: tool({
    description:
      'Launch or open a creative GUI application on the live 1280x720 Linux virtual desktop (blender, gimp, inkscape, mpv, feh), optionally opening a specific file from /workspace.',
    inputSchema: z.object({
      app: z.enum(['blender', 'gimp', 'inkscape', 'mpv', 'feh']),
      target_file: z
        .string()
        .optional()
        .describe('Optional file path in /workspace to open inside the application'),
    }),
  }),

  computer_screenshot: tool({
    description:
      'Capture a full 1280x720 screenshot of the live Linux X11 desktop showing open GUI windows (Blender, GIMP, Inkscape, mpv, etc.).',
    inputSchema: z.object({}),
  }),

  computer_mouse_action: tool({
    description:
      'Perform a GUI Computer Use mouse action at pixel coordinates (x, y) on the 1280x720 Linux virtual desktop.',
    inputSchema: z.object({
      action: z.enum([
        'left_click',
        'right_click',
        'middle_click',
        'double_click',
        'move',
        'drag',
        'scroll',
      ]),
      x: z.number().int().min(0).max(1280).describe('X coordinate on 1280x720 screen'),
      y: z.number().int().min(0).max(720).describe('Y coordinate on 1280x720 screen'),
      endX: z.number().int().min(0).max(1280).optional().describe('Target X for drag action'),
      endY: z.number().int().min(0).max(720).optional().describe('Target Y for drag action'),
      deltaY: z
        .number()
        .int()
        .optional()
        .describe('Scroll wheel amount (negative = scroll up, positive = scroll down)'),
    }),
  }),

  computer_keyboard_action: tool({
    description:
      'Send a shortcut key/chord (mode="press", e.g. "Tab", "ctrl+z", "shift+a") or type text (mode="type") into the active GUI window on the virtual desktop.',
    inputSchema: z.object({
      mode: z.enum(['press', 'type']),
      value: z.string().describe('Key chord to press or text string to type'),
    }),
  }),

  // =========================================================================
  // 6. Web Search & Web Fetch / Asset Download into /workspace
  // =========================================================================
  vm_web_search: tool({
    description:
      'Search the live web for factual research, tourism/brand details, creative references, or public-domain media URLs (uses Tavily/Serper when configured, with built-in DuckDuckGo & Wikipedia fallback).',
    inputSchema: z.object({
      query: z.string().describe('Search query (supports English, Traditional/Simplified Chinese, etc.)'),
      max_results: z.number().int().min(1).max(10).default(6),
    }),
  }),

  vm_web_fetch: tool({
    description:
      'Fetch text content from a web URL OR download a remote media/reference file (image, audio, video, SVG) directly into /workspace/work/ inside the VM when save_to_path is provided.',
    inputSchema: z.object({
      url: z.string().url().describe('HTTP/HTTPS URL to fetch or download'),
      save_to_path: z
        .string()
        .optional()
        .describe('Optional /workspace/work/... path to save binary media directly inside the VM'),
    }),
  }),
};

export const readOnlyPlanToolDefinitions: ToolSet = {
  load_skill: agentToolDefinitions.load_skill,
  ask_user_question: agentToolDefinitions.ask_user_question,
  vm_list_files: agentToolDefinitions.vm_list_files,
  vm_read_file: agentToolDefinitions.vm_read_file,
  vm_inspect_media: agentToolDefinitions.vm_inspect_media,
  vm_web_search: agentToolDefinitions.vm_web_search,
  vm_web_fetch: agentToolDefinitions.vm_web_fetch,
  blender_get_scene_info: agentToolDefinitions.blender_get_scene_info,
  blender_get_object_info: agentToolDefinitions.blender_get_object_info,
  computer_screenshot: agentToolDefinitions.computer_screenshot,
};

export interface ToolExecutionContext {
  step: number;
  sandbox: CreativeSandbox;
  referenceImages?: ReferenceImageInput[];
  abortSignal?: AbortSignal;
  emit: (event: AgentStreamEvent) => void;
  hasModifiedScene: boolean;
  hasExportedFiles: boolean;
  hasModifiedWorkspace?: boolean;
  nextArtifactVersion?: number;
  exportedArtifacts?: ExportedArtifact[];
  askedQuestion?: boolean;
  mcpSession?: ActiveMcpSession | null;
  runSubAgents?: (tasks: SubAgentTaskSpec[]) => Promise<string>;
}

export interface ExecutedToolOutcome {
  modelTextResult: string;
  uiSummary: string;
  isError?: boolean;
  capturedImage?: {
    source: 'viewport' | 'desktop' | 'reference' | 'media';
    label: string;
    base64: string;
    mediaType?: string;
  };
}

interface GeneratedImageOutput {
  base64: string;
  mediaType: string;
  modelId: string;
}

function decodeBase64Image(base64: string): Buffer {
  return Buffer.from(base64.replace(/^data:[^;]+;base64,/, ''), 'base64');
}

async function generateImageWithModel(
  modelId: string,
  prompt: string,
  refImages: ReferenceImageInput[],
  aspectRatio: '1:1' | '16:9' | '9:16' | '4:3' | '3:4' | '3:2' | '2:3',
  abortSignal?: AbortSignal
): Promise<GeneratedImageOutput> {
  if (isLanguageImageModelId(modelId)) {
    const contentParts = [
      { type: 'text' as const, text: prompt },
      ...refImages.map((img) => ({
        type: 'file' as const,
        data: decodeBase64Image(img.base64),
        mediaType: img.mediaType || 'image/png',
      })),
    ];

    const res = await generateText({
      model: getGatewayLanguageImageModel(modelId),
      messages: [{ role: 'user', content: contentParts }],
      providerOptions: {
        google: {
          responseModalities: ['IMAGE'],
          imageConfig: {
            aspectRatio,
          },
        },
      },
      abortSignal,
    });

    const imageFile = res.files?.find((f) =>
      f.mediaType?.startsWith('image/')
    );
    if (!imageFile) {
      throw new Error(`Model ${modelId} returned no image file.`);
    }

    return {
      base64: imageFile.base64,
      mediaType: imageFile.mediaType || 'image/jpeg',
      modelId,
    };
  }

  const { image } = await generateImage({
    model: getGatewayImageModel(modelId),
    prompt:
      refImages.length > 0
        ? {
            text: prompt,
            images: refImages.map((img) => decodeBase64Image(img.base64)),
          }
        : prompt,
    aspectRatio,
    abortSignal,
  });

  return {
    base64: image.base64,
    mediaType: image.mediaType || 'image/png',
    modelId,
  };
}

async function generateImageWithFallback(
  prompt: string,
  refImages: ReferenceImageInput[],
  aspectRatio: '1:1' | '16:9' | '9:16' | '4:3' | '3:4' | '3:2' | '2:3' = '16:9',
  abortSignal?: AbortSignal
): Promise<GeneratedImageOutput> {
  const candidates = getImageModelCandidates();
  const failures: string[] = [];

  for (const modelId of candidates) {
    if (abortSignal?.aborted) {
      throw new Error('Image generation cancelled by user.');
    }
    try {
      return await generateImageWithModel(
        modelId,
        prompt,
        refImages,
        aspectRatio,
        abortSignal
      );
    } catch (err) {
      if (abortSignal?.aborted) {
        throw err;
      }
      const msg = err instanceof Error ? err.message : String(err);
      failures.push(`${modelId}: ${msg}`);
    }
  }

  throw new Error(
    `All image generation models failed: ${failures.join(' | ')}`
  );
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function sanitizeFilename(name: string): string {
  const base = path.posix.basename(name.trim() || 'output.bin');
  const cleaned = base.replace(/[^a-zA-Z0-9._-]/g, '_');
  return cleaned.replace(/^v\d+_/, '') || 'output.bin';
}

function allocateArtifactVersion(ctx: ToolExecutionContext): number {
  const current = ctx.nextArtifactVersion ?? 1;
  ctx.nextArtifactVersion = current + 1;
  return current;
}

async function emitWorkspaceRefresh(ctx: ToolExecutionContext): Promise<void> {
  try {
    const files = await ctx.sandbox.listWorkspaceFiles();
    ctx.emit({ type: 'workspace_updated', files });
  } catch {
    // Non-fatal if listing fails on a mock or disconnected sandbox
  }
}

export async function executeAgentTool(
  toolName: string,
  rawArgs: unknown,
  ctx: ToolExecutionContext
): Promise<ExecutedToolOutcome> {
  const args = (rawArgs && typeof rawArgs === 'object' ? rawArgs : {}) as Record<
    string,
    unknown
  >;

  try {
    // Route pluggable external MCP tools
    if (toolName.startsWith('mcp__') && ctx.mcpSession) {
      const mcpRes = await ctx.mcpSession.callTool(toolName, args);
      return {
        modelTextResult: mcpRes.text,
        uiSummary: mcpRes.isError
          ? `MCP error: ${mcpRes.text.slice(0, 140)}`
          : `Executed ${toolName}`,
        isError: mcpRes.isError,
      };
    }

    switch (toolName) {
      // =====================================================================
      // Orchestration & Skills
      // =====================================================================
      case 'load_skill': {
        const name = String(args.skill_name ?? '');
        const body = loadSkillByName(name);
        if (!body) {
          const available = listAvailableSkills()
            .map((s) => s.name)
            .join(', ');
          return {
            modelTextResult: `Skill "${name}" not found. Available skills: ${available}`,
            uiSummary: `Skill "${name}" not found`,
            isError: true,
          };
        }
        return {
          modelTextResult: body,
          uiSummary: `Loaded skill "${name}"`,
        };
      }

      case 'update_todo_plan': {
        const rawSteps = Array.isArray(args.steps) ? args.steps : [];
        const steps: TodoStepItem[] = rawSteps
          .filter((s): s is Record<string, unknown> => Boolean(s && typeof s === 'object'))
          .map((s, idx) => ({
            id: String(s.id ?? idx + 1),
            title: String(s.title ?? `Step ${idx + 1}`),
            status:
              s.status === 'done' || s.status === 'in_progress'
                ? s.status
                : 'pending',
          }));
        ctx.emit({ type: 'todo_updated', steps });
        const doneCount = steps.filter((s) => s.status === 'done').length;
        return {
          modelTextResult: `Updated checklist (${doneCount}/${steps.length} done).`,
          uiSummary: `Checklist updated (${doneCount}/${steps.length} done)`,
        };
      }

      case 'ask_user_question': {
        const question = String(args.question ?? '').trim();
        const options = Array.isArray(args.options)
          ? args.options.map((o) => String(o)).filter(Boolean)
          : [];
        const recommendedIndex = Number(args.recommended_index ?? 0);
        ctx.askedQuestion = true;
        ctx.emit({
          type: 'question_asked',
          payload: { question, options, recommendedIndex },
        });
        return {
          modelTextResult: `Question presented to user: "${question}" with options: ${options.join(' | ')}. Stop calling tools now and wait for the user's answer.`,
          uiSummary: `Asked user: ${question.slice(0, 100)}`,
        };
      }

      case 'delegate_subagents': {
        if (!ctx.runSubAgents) {
          return {
            modelTextResult:
              'Sub-agent delegation is not enabled in this execution context; execute the steps directly.',
            uiSummary: 'Sub-agent delegation unavailable in current context',
            isError: true,
          };
        }
        const rawTasks = Array.isArray(args.tasks) ? args.tasks : [];
        const tasks: SubAgentTaskSpec[] = rawTasks
          .filter((t): t is Record<string, unknown> => Boolean(t && typeof t === 'object'))
          .map((t, idx) => ({
            name: String(t.name ?? `SubTask_${idx + 1}`),
            role: t.role ? String(t.role) : undefined,
            instructions: String(t.instructions ?? ''),
          }))
          .filter((t) => t.instructions.length > 0);

        if (tasks.length === 0) {
          return {
            modelTextResult: 'No valid tasks provided to delegate_subagents.',
            uiSummary: 'No valid sub-agent tasks provided',
            isError: true,
          };
        }

        const report = await ctx.runSubAgents(tasks);
        return {
          modelTextResult: report,
          uiSummary: `Completed ${tasks.length} parallel sub-agent${tasks.length === 1 ? '' : 's'}`,
        };
      }

      // =====================================================================
      // Universal VM Shell, Files, Media Inspector & Artifact Export
      // =====================================================================
      case 'vm_bash': {
        const command = String(args.command ?? '');
        const cwd = args.cwd ? String(args.cwd) : '/workspace';
        const timeoutMs = args.timeout_ms ? Number(args.timeout_ms) : 120_000;
        const desc = args.description ? String(args.description) : '';
        const res = await ctx.sandbox.execCommand(command, { cwd, timeoutMs });
        ctx.hasModifiedWorkspace = true;
        await emitWorkspaceRefresh(ctx);

        const combined = [
          `exitCode: ${res.exitCode}`,
          res.stdout ? `stdout:\n${res.stdout}` : '',
          res.stderr ? `stderr:\n${res.stderr}` : '',
        ]
          .filter(Boolean)
          .join('\n');

        return {
          modelTextResult: combined,
          uiSummary:
            res.exitCode === 0
              ? desc || `Shell command succeeded`
              : `Shell exited with code ${res.exitCode}: ${(res.stderr || res.stdout).slice(0, 140)}`,
          isError: res.exitCode !== 0,
        };
      }

      case 'vm_list_files': {
        const files = await ctx.sandbox.listWorkspaceFiles();
        ctx.emit({ type: 'workspace_updated', files });
        return {
          modelTextResult: JSON.stringify(files, null, 2),
          uiSummary: `Listed ${files.length} file${files.length === 1 ? '' : 's'} in /workspace`,
        };
      }

      case 'vm_read_file': {
        const target = normalizeWorkspacePath(String(args.path ?? ''));
        const bytes = await ctx.sandbox.readWorkspaceFile(target);
        const text = Buffer.from(bytes).toString('utf-8').slice(0, 32_000);
        return {
          modelTextResult: text,
          uiSummary: `Read ${path.posix.basename(target)} (${formatBytes(bytes.byteLength)})`,
        };
      }

      case 'vm_write_file': {
        const target = normalizeWorkspacePath(String(args.path ?? ''));
        const content = String(args.content ?? '');
        const entry = await ctx.sandbox.writeWorkspaceFile(target, content);
        ctx.hasModifiedWorkspace = true;
        await emitWorkspaceRefresh(ctx);
        return {
          modelTextResult: `Wrote ${entry.path} (${formatBytes(entry.sizeBytes)}).`,
          uiSummary: `Wrote ${entry.name} (${formatBytes(entry.sizeBytes)})`,
        };
      }

      case 'vm_inspect_media': {
        const target = normalizeWorkspacePath(String(args.path ?? ''));
        const info = await ctx.sandbox.inspectMedia(target);
        const label =
          info.previewLabel || `Media Inspection (${path.posix.basename(target)})`;

        if (info.previewImageBase64) {
          ctx.emit({
            type: 'screenshot',
            step: ctx.step,
            source: 'media',
            label,
            imageBase64: info.previewImageBase64,
            mediaType: 'image/png',
          });
        }

        const { previewImageBase64: _omit, ...metadataSummary } = info;
        return {
          modelTextResult:
            JSON.stringify(metadataSummary) +
            (info.previewImageBase64
              ? '\nRefer to the attached visual preview image (or video keyframe contact sheet) to verify quality.'
              : ''),
          uiSummary: `Inspected ${path.posix.basename(target)} (${info.kind})`,
          capturedImage: info.previewImageBase64
            ? {
                source: 'media',
                label,
                base64: info.previewImageBase64,
                mediaType: 'image/png',
              }
            : undefined,
        };
      }

      case 'vm_extract_image_layers': {
        const inputPath = normalizeWorkspacePath(String(args.input_path ?? ''));
        const outputDir = normalizeWorkspacePath(
          String(args.output_dir || `/workspace/work/layers_${Date.now()}`)
        );
        const esc = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`;
        const cmd = `SCRIPT=/opt/blender-builder/image_extractor.py; [ -f /tmp/blender-builder/image_extractor.py ] && SCRIPT=/tmp/blender-builder/image_extractor.py; python3 "$SCRIPT" ${esc(inputPath)} ${esc(outputDir)}`;
        const execRes = await ctx.sandbox.execCommand(cmd, {
          cwd: '/workspace',
          timeoutMs: 120_000,
        });
        if (execRes.exitCode !== 0) {
          throw new Error(
            execRes.stderr.trim() || execRes.stdout.trim() || 'Layer extraction failed'
          );
        }
        const lastLine = execRes.stdout.trim().split('\n').pop() || '';
        const parsed = JSON.parse(lastLine) as {
          status: 'ok' | 'error';
          result?: Record<string, unknown>;
          error?: string;
        };
        if (parsed.status !== 'ok' || !parsed.result) {
          throw new Error(parsed.error || 'image_extractor.py returned error');
        }
        ctx.hasModifiedWorkspace = true;
        await emitWorkspaceRefresh(ctx);
        const palette = Array.isArray(parsed.result.palette)
          ? (parsed.result.palette as string[]).join(', ')
          : '';
        return {
          modelTextResult: JSON.stringify(parsed.result, null, 2),
          uiSummary: `Extracted foreground/background layers & palette (${palette})`,
        };
      }

      case 'vm_export_artifact': {
        const sourcePath = normalizeWorkspacePath(String(args.source_path ?? ''));
        const rawName = String(args.filename || path.posix.basename(sourcePath));
        const cleanName = sanitizeFilename(rawName);
        const label = String(args.label || cleanName);
        const compareBeforePath = args.compare_before_path
          ? normalizeWorkspacePath(String(args.compare_before_path))
          : undefined;

        const version = allocateArtifactVersion(ctx);
        const destFilename = `v${version}_${cleanName}`;
        const destPath = `/workspace/exports/${destFilename}`;

        const bytes = await ctx.sandbox.readWorkspaceFile(sourcePath);
        const written = await ctx.sandbox.writeWorkspaceFile(destPath, bytes);

        let metadata: Record<string, unknown> | undefined;
        try {
          const inspected = await ctx.sandbox.inspectMedia(destPath);
          metadata = inspected.metadata;
        } catch {
          // Optional metadata enrichment
        }

        const rawKind = classifyMediaKind(destPath);
        const artifactKind: ExportedArtifact['kind'] =
          rawKind === 'code' ? 'other' : rawKind;

        const artifact: ExportedArtifact = {
          id: `art-${Date.now()}-v${version}`,
          version,
          filename: destFilename,
          path: destPath,
          kind: artifactKind,
          mimeType: written.mimeType || guessMimeType(destPath),
          sizeBytes: written.sizeBytes,
          label,
          compareBeforePath,
          metadata,
          timestamp: Date.now(),
        };

        ctx.hasExportedFiles = true;
        if (!ctx.exportedArtifacts) ctx.exportedArtifacts = [];
        ctx.exportedArtifacts.push(artifact);

        ctx.emit({
          type: 'artifact_exported',
          sandboxId: ctx.sandbox.id,
          artifact,
        });
        await emitWorkspaceRefresh(ctx);

        return {
          modelTextResult: JSON.stringify(artifact),
          uiSummary: `Exported v${version}: ${destFilename} (${formatBytes(written.sizeBytes)})`,
        };
      }

      // =====================================================================
      // AI Generative Image / Editing -> /workspace
      // =====================================================================
      case 'ai_generate_image': {
        const imgPrompt = String(args.prompt ?? '').trim();
        const outPath = normalizeWorkspacePath(
          String(args.output_path || `/workspace/work/ai_img_${Date.now()}.png`)
        );
        const aspect = (args.aspect_ratio as
          | '1:1'
          | '16:9'
          | '9:16'
          | '4:3'
          | '3:4'
          | '3:2'
          | '2:3') || '16:9';
        const label = String(args.label || `AI Image (${path.posix.basename(outPath)})`);

        const inputImages: ReferenceImageInput[] = [];
        if (Array.isArray(args.input_paths)) {
          for (const p of args.input_paths) {
            const safeIn = normalizeWorkspacePath(String(p));
            const bytes = await ctx.sandbox.readWorkspaceFile(safeIn);
            inputImages.push({
              base64: Buffer.from(bytes).toString('base64'),
              mediaType: guessMimeType(safeIn),
              name: path.posix.basename(safeIn),
            });
          }
        }
        if (args.use_user_reference_images && ctx.referenceImages?.length) {
          inputImages.push(...ctx.referenceImages);
        }

        const generated = await generateImageWithFallback(
          imgPrompt,
          inputImages,
          aspect,
          ctx.abortSignal
        );

        const imgBytes = Buffer.from(generated.base64, 'base64');
        const written = await ctx.sandbox.writeWorkspaceFile(outPath, imgBytes);
        ctx.hasModifiedWorkspace = true;
        await emitWorkspaceRefresh(ctx);

        ctx.emit({
          type: 'screenshot',
          step: ctx.step,
          source: 'reference',
          label,
          imageBase64: generated.base64,
          mediaType: generated.mediaType,
        });

        return {
          modelTextResult: `Generated image using ${generated.modelId} and saved to ${written.path} (${formatBytes(written.sizeBytes)}). Inspect the attached preview image before compositing or exporting.`,
          uiSummary: `Saved ${written.name} via ${generated.modelId}`,
          capturedImage: {
            source: 'reference',
            label,
            base64: generated.base64,
            mediaType: generated.mediaType,
          },
        };
      }

      case 'generate_component_turnaround': {
        const componentName = String(args.component_name ?? 'Component');
        const visualDesc = String(args.visual_description ?? '');
        const views = String(
          args.views ??
            'Front orthographic view, Side profile view, Back view, and 3/4 isometric view'
        );
        const useRef = args.use_user_reference_image !== false;
        const refImages = useRef ? ctx.referenceImages ?? [] : [];

        const sheetPrompt = [
          `Clean 3D modeling reference turnaround sheet of ONLY the isolated component "${componentName}".`,
          refImages.length > 0
            ? 'Extract this specific component from the provided reference image, preserving its silhouette, colors, and style while sharpening and supplementing any vague, occluded, or small structural details.'
            : 'Render crisp, well-defined 3D modeling geometry and material details.',
          `Component details: ${visualDesc}`,
          `Single-image multi-view layout: ${views} arranged cleanly side-by-side in one cohesive grid on a solid neutral light-gray studio background, matching proportions and scale across all angles, even studio lighting, no background clutter.`,
        ].join(' ');

        const generated = await generateImageWithFallback(
          sheetPrompt,
          refImages,
          '16:9',
          ctx.abortSignal
        );

        // Persist turnaround sheet into /workspace/work/ when sandbox supports workspace writes
        try {
          const safeComp = componentName.replace(/[^a-zA-Z0-9_-]/g, '_');
          await ctx.sandbox.writeWorkspaceFile(
            `/workspace/work/turnaround_${safeComp}.png`,
            Buffer.from(generated.base64, 'base64')
          );
        } catch {
          // Optional persistence
        }

        const label = `Multi-View Sheet (${componentName})`;
        ctx.emit({
          type: 'screenshot',
          step: ctx.step,
          source: 'reference',
          label,
          imageBase64: generated.base64,
          mediaType: generated.mediaType,
        });

        return {
          modelTextResult: `Generated 16:9 multi-view turnaround sheet for "${componentName}" using ${generated.modelId} (${views}). Inspect the attached reference image sheet to model this component accurately in 3D.`,
          uiSummary: `Generated multi-view sheet for ${componentName} (${generated.modelId})`,
          capturedImage: {
            source: 'reference',
            label,
            base64: generated.base64,
            mediaType: generated.mediaType,
          },
        };
      }

      // =====================================================================
      // Blender 3D MCP & Animation Tools
      // =====================================================================
      case 'blender_get_scene_info': {
        const info = await ctx.sandbox.callBlenderMcp<Record<string, unknown>>(
          'get_scene_info'
        );
        const count = Number(info.objects_count ?? 0);
        return {
          modelTextResult: JSON.stringify(info),
          uiSummary: `Inspected Blender scene (${count} objects)`,
        };
      }

      case 'blender_get_object_info': {
        const name = String(args.name ?? '');
        const info = await ctx.sandbox.callBlenderMcp<Record<string, unknown>>(
          'get_object_info',
          { name }
        );
        return {
          modelTextResult: JSON.stringify(info),
          uiSummary: `Inspected object "${name}"`,
        };
      }

      case 'blender_execute_code': {
        const code = String(args.code ?? '');
        const desc = String(args.description ?? 'Executed bpy modeling script');
        const res = await ctx.sandbox.callBlenderMcp<{
          stdout: string;
          stderr: string;
          objects_count: number;
        }>('execute_code', { code });
        ctx.hasModifiedScene = true;
        ctx.hasExportedFiles = false;
        return {
          modelTextResult: JSON.stringify(res),
          uiSummary: `${desc} (${res.objects_count} objects in scene)`,
        };
      }

      case 'blender_viewport_screenshot': {
        const viewAngle = String(args.view_angle ?? 'iso');
        const autoFrame = args.auto_frame !== false;
        const renderMode =
          args.render_mode === 'eevee' || args.render_mode === 'cycles'
            ? args.render_mode
            : 'workbench';
        const shot =
          await ctx.sandbox.callBlenderMcp<BlenderViewportScreenshotResult>(
            'get_viewport_screenshot',
            {
              view_angle: viewAngle,
              auto_frame: autoFrame,
              render_mode: renderMode,
              width: 800,
              height: 600,
            }
          );
        const label =
          renderMode === 'workbench'
            ? `3D Viewport (${viewAngle})`
            : `Lit Render (${viewAngle} · ${renderMode.toUpperCase()})`;
        ctx.emit({
          type: 'screenshot',
          step: ctx.step,
          source: 'viewport',
          label,
          imageBase64: shot.image_base64,
        });
        return {
          modelTextResult: `Captured ${shot.width}x${shot.height} ${renderMode} render (${viewAngle}). Refer to the attached visual observation image.`,
          uiSummary: `Captured ${label} snapshot`,
          capturedImage: {
            source: 'viewport',
            label,
            base64: shot.image_base64,
          },
        };
      }

      case 'blender_render_animation': {
        const outputPath = normalizeWorkspacePath(
          String(args.output_path || '/workspace/work/blender_render.mp4')
        );
        const animRes = await ctx.sandbox.callBlenderMcp<BlenderAnimationResult>(
          'render_animation',
          {
            mode: String(args.mode || 'turntable'),
            output_path: outputPath,
            duration_sec: Number(args.duration_sec ?? 4),
            fps: Number(args.fps ?? 24),
            width: Number(args.width ?? 960),
            height: Number(args.height ?? 540),
            render_mode: String(args.render_mode || 'eevee'),
            transparent_bg: Boolean(args.transparent_bg),
            ...(args.frame_start !== undefined ? { frame_start: Number(args.frame_start) } : {}),
            ...(args.frame_end !== undefined ? { frame_end: Number(args.frame_end) } : {}),
          }
        );
        ctx.hasModifiedWorkspace = true;
        await emitWorkspaceRefresh(ctx);
        return {
          modelTextResult: JSON.stringify(animRes),
          uiSummary: `Rendered ${animRes.frames}-frame ${animRes.mode} video (${formatBytes(animRes.size_bytes)})`,
        };
      }

      case 'blender_export_files': {
        const version = allocateArtifactVersion(ctx);
        const basename = `v${version}_model`;
        const exported = await ctx.sandbox.callBlenderMcp<BlenderExportResult>(
          'export_files',
          {
            include_lights_cameras: Boolean(args.include_lights_cameras),
            output_dir: '/workspace/exports',
            basename,
          }
        );
        ctx.hasExportedFiles = true;
        const ts = Date.now();
        ctx.emit({
          type: 'export_ready',
          sandboxId: ctx.sandbox.id,
          glbSizeBytes: exported.glb_size_bytes,
          blendSizeBytes: exported.blend_size_bytes,
          exportedObjects: exported.exported_objects,
          timestamp: ts,
        });

        const artifact: ExportedArtifact = {
          id: `art-${ts}-v${version}`,
          version,
          filename: `${basename}.glb`,
          path: exported.glb_path || `/workspace/exports/${basename}.glb`,
          kind: '3d',
          mimeType: 'model/gltf-binary',
          sizeBytes: exported.glb_size_bytes,
          label: String(args.label || `3D Model v${version}`),
          companionBlendPath:
            exported.blend_path || `/workspace/exports/${basename}.blend`,
          metadata: {
            exported_objects: exported.exported_objects,
            blend_size_bytes: exported.blend_size_bytes,
          },
          timestamp: ts,
        };
        if (!ctx.exportedArtifacts) ctx.exportedArtifacts = [];
        ctx.exportedArtifacts.push(artifact);
        ctx.emit({
          type: 'artifact_exported',
          sandboxId: ctx.sandbox.id,
          artifact,
        });
        await emitWorkspaceRefresh(ctx);

        const summary = `Exported model.glb (${formatBytes(
          exported.glb_size_bytes
        )}) & model.blend (${formatBytes(exported.blend_size_bytes)})`;
        return {
          modelTextResult: JSON.stringify(exported),
          uiSummary: summary,
        };
      }

      // =====================================================================
      // Desktop GUI Applications & X11 Computer Use
      // =====================================================================
      case 'desktop_open_app': {
        const app = String(args.app ?? 'blender') as DesktopAppName;
        const target = args.target_file ? String(args.target_file) : undefined;
        const msg = await ctx.sandbox.openDesktopApp(app, target, (statusMsg) =>
          ctx.emit({ type: 'status', message: statusMsg })
        );
        return {
          modelTextResult: msg,
          uiSummary: msg,
        };
      }

      case 'computer_screenshot': {
        const buf = await ctx.sandbox.desktopScreenshot();
        const b64 = buf.toString('base64');
        const label = 'Linux VM Desktop (1280x720)';
        ctx.emit({
          type: 'screenshot',
          step: ctx.step,
          source: 'desktop',
          label,
          imageBase64: b64,
        });
        return {
          modelTextResult:
            'Captured 1280x720 Linux desktop screenshot. Refer to the attached visual observation image.',
          uiSummary: 'Captured live Linux VM desktop screenshot',
          capturedImage: {
            source: 'desktop',
            label,
            base64: b64,
          },
        };
      }

      case 'computer_mouse_action': {
        const msg = await ctx.sandbox.mouseAction({
          action: args.action as
            | 'left_click'
            | 'right_click'
            | 'middle_click'
            | 'double_click'
            | 'move'
            | 'drag'
            | 'scroll',
          x: Number(args.x ?? 640),
          y: Number(args.y ?? 360),
          endX: args.endX !== undefined ? Number(args.endX) : undefined,
          endY: args.endY !== undefined ? Number(args.endY) : undefined,
          deltaY: args.deltaY !== undefined ? Number(args.deltaY) : undefined,
        });
        return {
          modelTextResult: msg,
          uiSummary: msg,
        };
      }

      case 'computer_keyboard_action': {
        const msg = await ctx.sandbox.keyboardAction({
          mode: args.mode === 'type' ? 'type' : 'press',
          value: String(args.value ?? ''),
        });
        return {
          modelTextResult: msg,
          uiSummary: msg,
        };
      }

      case 'vm_web_search': {
        const query = String(args.query ?? '').trim();
        const maxResults = Number(args.max_results ?? 6);
        const results = await performWebSearch(query, maxResults);
        return {
          modelTextResult: JSON.stringify(results, null, 2),
          uiSummary: `Web search "${query.slice(0, 48)}" (${results.length} results)`,
        };
      }

      case 'vm_web_fetch': {
        const url = String(args.url ?? '').trim();
        const saveTo = args.save_to_path ? String(args.save_to_path).trim() : '';
        if (saveTo) {
          const safeDest = normalizeWorkspacePath(saveTo);
          const parsedUrl = new URL(url);
          if (!['http:', 'https:'].includes(parsedUrl.protocol)) {
            throw new Error('Only http:// and https:// URLs are allowed.');
          }
          const resp = await fetch(parsedUrl.toString(), {
            headers: {
              'User-Agent':
                'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36',
            },
            signal: AbortSignal.timeout(30_000),
          });
          if (!resp.ok) {
            throw new Error(`HTTP ${resp.status} downloading ${url}`);
          }
          const bytes = new Uint8Array(await resp.arrayBuffer());
          const entry = await ctx.sandbox.writeWorkspaceFile(safeDest, bytes);
          ctx.hasModifiedWorkspace = true;
          await emitWorkspaceRefresh(ctx);
          return {
            modelTextResult: `Downloaded ${url} -> ${entry.path} (${formatBytes(entry.sizeBytes)}, ${entry.mimeType}).`,
            uiSummary: `Downloaded ${entry.name} (${formatBytes(entry.sizeBytes)})`,
          };
        }

        const fetched = await fetchWebText(url);
        return {
          modelTextResult: `URL: ${fetched.url}\nContent-Type: ${fetched.contentType}\n\n${fetched.text}`,
          uiSummary: `Fetched ${new URL(url).hostname}`,
        };
      }

      default:
        return {
          modelTextResult: `Unknown tool: ${toolName}`,
          uiSummary: `Unknown tool: ${toolName}`,
          isError: true,
        };
    }
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return {
      modelTextResult: `Error executing ${toolName}: ${message}`,
      uiSummary: `Failed: ${message.slice(0, 180)}`,
      isError: true,
    };
  }
}
