import { generateImage, generateText, tool } from 'ai';
import { z } from 'zod';
import {
  BlenderExportResult,
  BlenderSandbox,
  BlenderViewportScreenshotResult,
} from '@/lib/sandbox';
import { AgentStreamEvent, ReferenceImageInput } from './events';
import {
  getGatewayImageModel,
  getGatewayLanguageImageModel,
  getImageModelCandidates,
  isLanguageImageModelId,
} from './gateway';
import {
  getConfiguredOpenCodeModelId,
  mintVmProxyToken,
  resolveVmProxyBaseUrl,
  revokeVmProxyToken,
} from './vm-proxy-tokens';

export const agentToolDefinitions = {
  blender_get_scene_info: tool({
    description:
      'Inspect the current Blender scene, returning all objects with their world-space bounding boxes (bbox_min, bbox_max, dimensions), materials, active camera, and combined geometry bounds.',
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
      'Render an 800x600 3D viewport snapshot from a chosen angle and attach the image for visual verification. Use render_mode="workbench" for fast geometry/alignment checks, and render_mode="eevee" (or "cycles") for the final lit render with real shadows, world atmosphere, reflections, and emissive glow.',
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
        .describe('Use "workbench" for fast geometry checks, "eevee" for real shadows/lighting/emission, or "cycles" for raytraced lighting'),
    }),
  }),

  computer_screenshot: tool({
    description:
      'Capture a full 1280x720 screenshot of the live Linux X11 desktop showing the entire Blender GUI window, panels, and popups.',
    inputSchema: z.object({}),
  }),

  computer_mouse_action: tool({
    description:
      'Perform a GUI Computer Use mouse action at pixel coordinates (x, y) on the 1280x720 Linux virtual desktop running Blender.',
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
        .describe('Scroll wheel amount (negative = scroll up / zoom in, positive = scroll down / zoom out)'),
    }),
  }),

  computer_keyboard_action: tool({
    description:
      'Send a Blender shortcut key/chord (mode="press", e.g. "Tab", "z", "Home", "ctrl+z", "shift+a") or type text (mode="type") into the active GUI field on the virtual desktop.',
    inputSchema: z.object({
      mode: z.enum(['press', 'type']),
      value: z.string().describe('Key chord to press or text string to type'),
    }),
  }),

  blender_export_files: tool({
    description:
      'Save and export the finished 3D scene to /tmp/exports/model.glb (glTF 2.0 binary with modifiers applied) and /tmp/exports/model.blend (packed native Blender file) so the user can preview and download them.',
    inputSchema: z.object({
      include_lights_cameras: z
        .boolean()
        .default(false)
        .describe('Keep false so .glb contains tightly framed 3D model geometry while .blend keeps full lights & cameras'),
    }),
  }),

  generate_component_turnaround: tool({
    description:
      'Use the configured ZDR-compatible image generation model (google/gemini-3.1-flash-image with automatic ZDR fallbacks) to extract a specific component from the user reference image (and sharpen/supplement vague or small details) into a single multi-view orthographic turnaround sheet (Front, Side, Back, 3/4 view in one image) for accurate 3D modeling. Can be called in parallel for multiple components.',
    inputSchema: z.object({
      component_name: z
        .string()
        .describe('Short component identifier, e.g. "Main_Chassis", "Part_Turret", "Part_WheelAssembly"'),
      visual_description: z
        .string()
        .describe('Detailed description of this isolated component, its structure, colors, materials, and any fine details to clarify or supplement if vague/small in the original image'),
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

  delegate_to_opencode: tool({
    description:
      'Delegate a focused 3D Blender modeling or scripting task to the autonomous OpenCode AI co-builder running inside the VM. OpenCode connects locally to Blender MCP on 127.0.0.1:9876, builds geometry directly into the live scene inside target_collection, verifies bounding boxes, and returns a concise report so you can visually inspect with blender_viewport_screenshot.',
    inputSchema: z.object({
      target_collection: z
        .string()
        .describe(
          'Exact Blender collection name OpenCode owns for this task, e.g. "Part_LandingGear" or "Part_RooftopDetails"'
        ),
      task: z
        .string()
        .describe(
          'Detailed modeling specification including world-space anchor coordinates (X, Y, Z), bounding dimensions in meters, geometry details, and glTF-safe Principled BSDF materials'
        ),
    }),
  }),
};

export interface ToolExecutionContext {
  step: number;
  sandbox: BlenderSandbox;
  referenceImages?: ReferenceImageInput[];
  abortSignal?: AbortSignal;
  emit: (event: AgentStreamEvent) => void;
  hasModifiedScene: boolean;
  hasExportedFiles: boolean;
}

export interface ExecutedToolOutcome {
  modelTextResult: string;
  uiSummary: string;
  isError?: boolean;
  capturedImage?: {
    source: 'viewport' | 'desktop' | 'reference';
    label: string;
    base64: string;
    mediaType?: string;
  };
}

interface GeneratedTurnaroundImage {
  base64: string;
  mediaType: string;
  modelId: string;
}

function decodeBase64Image(base64: string): Buffer {
  return Buffer.from(base64.replace(/^data:[^;]+;base64,/, ''), 'base64');
}

async function generateTurnaroundWithModel(
  modelId: string,
  sheetPrompt: string,
  refImages: ReferenceImageInput[],
  abortSignal?: AbortSignal
): Promise<GeneratedTurnaroundImage> {
  if (isLanguageImageModelId(modelId)) {
    const contentParts = [
      { type: 'text' as const, text: sheetPrompt },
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
            aspectRatio: '16:9',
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
            text: sheetPrompt,
            images: refImages.map((img) => decodeBase64Image(img.base64)),
          }
        : sheetPrompt,
    aspectRatio: '16:9',
    abortSignal,
  });

  return {
    base64: image.base64,
    mediaType: image.mediaType || 'image/png',
    modelId,
  };
}

async function generateTurnaroundWithFallback(
  sheetPrompt: string,
  refImages: ReferenceImageInput[],
  abortSignal?: AbortSignal
): Promise<GeneratedTurnaroundImage> {
  const candidates = getImageModelCandidates();
  const failures: string[] = [];

  for (const modelId of candidates) {
    if (abortSignal?.aborted) {
      throw new Error('Image generation cancelled by user.');
    }
    try {
      return await generateTurnaroundWithModel(
        modelId,
        sheetPrompt,
        refImages,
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
    switch (toolName) {
      case 'blender_get_scene_info': {
        const info = await ctx.sandbox.callBlenderMcp<Record<string, unknown>>(
          'get_scene_info'
        );
        const count = Number(info.objects_count ?? 0);
        return {
          modelTextResult: JSON.stringify(info),
          uiSummary: `Inspected scene (${count} objects)`,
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
            'Captured 1280x720 Linux desktop screenshot showing the live Blender GUI. Refer to the attached visual observation image.',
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

      case 'blender_export_files': {
        const exported = await ctx.sandbox.callBlenderMcp<BlenderExportResult>(
          'export_files',
          {
            include_lights_cameras: Boolean(args.include_lights_cameras),
          }
        );
        ctx.hasExportedFiles = true;
        ctx.emit({
          type: 'export_ready',
          sandboxId: ctx.sandbox.id,
          glbSizeBytes: exported.glb_size_bytes,
          blendSizeBytes: exported.blend_size_bytes,
          exportedObjects: exported.exported_objects,
          timestamp: Date.now(),
        });
        const summary = `Exported model.glb (${formatBytes(
          exported.glb_size_bytes
        )}) & model.blend (${formatBytes(exported.blend_size_bytes)})`;
        return {
          modelTextResult: JSON.stringify(exported),
          uiSummary: summary,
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

        const generated = await generateTurnaroundWithFallback(
          sheetPrompt,
          refImages,
          ctx.abortSignal
        );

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

      case 'delegate_to_opencode': {
        const targetCollection = String(
          args.target_collection ?? 'Part_OpenCode'
        ).trim();
        const task = String(args.task ?? '').trim();
        if (!task) {
          return {
            modelTextResult: 'delegate_to_opencode requires a non-empty task.',
            uiSummary: 'Missing OpenCode task',
            isError: true,
          };
        }

        const proxyBaseUrl = resolveVmProxyBaseUrl(ctx.sandbox.provider);
        if (!proxyBaseUrl) {
          const msg =
            'Cannot run in-VM OpenCode securely: no reachable VM LLM proxy URL is configured. Set VM_LLM_PROXY_PUBLIC_URL (or deploy on Vercel / use VM_PROVIDER=docker). Raw AI_GATEWAY_API_KEY is never sent into the VM.';
          return {
            modelTextResult: msg,
            uiSummary: 'OpenCode proxy URL not configured',
            isError: true,
          };
        }

        const model = getConfiguredOpenCodeModelId();
        const tokenRecord = mintVmProxyToken({
          sandboxId: ctx.sandbox.id,
          allowedModels: [model],
          ttlMs: 60 * 60 * 1000,
          maxRequests: 200,
        });

        ctx.emit({
          type: 'status',
          message: `Delegating "${targetCollection}" to in-VM OpenCode co-builder (${model})...`,
        });

        const fullPrompt = [
          `Target Collection: ${targetCollection}`,
          'Mode: live_scene (build directly into the live Blender GUI via local `blender` MCP tools).',
          'Do NOT delete or modify objects outside your target collection.',
          '',
          'Task:',
          task,
          '',
          'After building, call `blender_get_scene_info` to verify your new objects and world-space bounding boxes, then return a concise summary.',
        ].join('\n');

        try {
          const result = await ctx.sandbox.runOpenCode({
            prompt: fullPrompt,
            model,
            proxyBaseUrl,
            proxyToken: tokenRecord.token,
          });

          if (result.exitCode !== 0) {
            const errDetail = (result.stderr || result.output || 'Unknown error').slice(0, 1500);
            return {
              modelTextResult: `OpenCode exited with code ${result.exitCode} while building "${targetCollection}":\n${errDetail}`,
              uiSummary: `OpenCode failed on ${targetCollection} (exit ${result.exitCode})`,
              isError: true,
            };
          }

          ctx.hasModifiedScene = true;
          const trimmedOutput = (result.output || 'Completed without text output.').slice(0, 4000);
          return {
            modelTextResult: `OpenCode finished building "${targetCollection}" in the live Blender scene:\n\n${trimmedOutput}\n\nNext: call blender_viewport_screenshot to visually verify the result.`,
            uiSummary: `OpenCode built "${targetCollection}"`,
          };
        } finally {
          revokeVmProxyToken(tokenRecord.token);
        }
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
