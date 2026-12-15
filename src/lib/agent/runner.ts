import {
  LanguageModel,
  ModelMessage,
  ToolResultPart,
  UserContent,
  generateObject,
  generateText,
  streamText,
} from 'ai';
import { z } from 'zod';
import {
  BlenderExportResult,
  BlenderSandbox,
  BlenderViewportScreenshotResult,
} from '@/lib/sandbox';
import { BuilderMode, buildSystemPrompt } from '@/lib/skills-loader';
import {
  AgentStreamEvent,
  ConversationHistoryTurn,
  ReferenceImageInput,
} from './events';
import {
  getConfiguredModelId,
  getConfiguredPlannerQaModelId,
  getConfiguredPlannerQaReasoningEffort,
  getGatewayModel,
  getGatewayPlannerQaModel,
} from './gateway';
import {
  ToolExecutionContext,
  agentToolDefinitions,
  executeAgentTool,
} from './tools';

const VISUAL_OBSERVATION_MARKER = '[Visual Observation]';

const ComplexBuildPlanSchema = z.object({
  summary: z
    .string()
    .describe('1-2 sentence overview of the 3D scene and overall dimensions in meters'),
  mainFramework: z.object({
    name: z.string().describe('Collection name, e.g. "00_Main_Framework"'),
    spec: z
      .string()
      .describe(
        'Concise geometry, dimensions, and world-space anchor coordinates (X, Y, Z) for sub-parts'
      ),
    materials: z
      .string()
      .describe('Concise glTF-safe Principled BSDF colors/roughness/metallic'),
  }),
  components: z
    .array(
      z.object({
        partName: z
          .string()
          .describe('Isolated collection name, e.g. "Part_Photographer"'),
        anchorPoint: z
          .string()
          .describe('Target (X, Y, Z) attachment point & bounding size in meters'),
        spec: z
          .string()
          .describe(
            'Concise geometry details, modifiers, and Principled BSDF materials for ONLY this component'
          ),
        needsTurnaround: z
          .boolean()
          .describe(
            'True only for complex, occluded, vague, or small hero parts that benefit from a generated multi-view turnaround sheet'
          ),
        turnaroundPrompt: z
          .string()
          .describe(
            'Short visual description if needsTurnaround is true, or empty string "" if false'
          ),
      })
    )
    .min(1)
    .max(6),
  lightingPlan: z
    .string()
    .describe('Concise World background + key/fill/rim/neon lights'),
  qaChecklist: z
    .array(z.string())
    .min(3)
    .max(5)
    .describe('3-5 short bullet items to verify'),
});

/**
 * Keeps full base64 PNG image buffers only for the `keepLatest` most recent
 * visual observation messages so multi-step 3D build loops stay lightweight,
 * fast, and inexpensive on Vercel AI Gateway.
 */
export function pruneVisualHistory(
  messages: ModelMessage[],
  keepLatest = 2
): ModelMessage[] {
  const visualIndices: number[] = [];

  messages.forEach((msg, idx) => {
    if (msg.role === 'user' && Array.isArray(msg.content)) {
      const hasMarker = msg.content.some(
        (part) =>
          part.type === 'text' && part.text.startsWith(VISUAL_OBSERVATION_MARKER)
      );
      if (hasMarker) {
        visualIndices.push(idx);
      }
    }
  });

  if (visualIndices.length <= keepLatest) {
    return messages;
  }

  const indicesToPrune = new Set(
    visualIndices.slice(0, visualIndices.length - keepLatest)
  );

  return messages.map((msg, idx) => {
    if (!indicesToPrune.has(idx)) {
      return msg;
    }
    return {
      role: 'user',
      content: `${VISUAL_OBSERVATION_MARKER} (Earlier screenshot omitted from context window to save tokens; capture a fresh screenshot if needed.)`,
    };
  });
}

function getMaxSteps(mode: BuilderMode): number {
  const parsed = Number(process.env.MAX_AGENT_STEPS);
  const envSteps =
    Number.isFinite(parsed) && parsed >= 3 && parsed <= 60 ? parsed : 30;
  return mode === 'complex' ? Math.max(envSteps, 30) : envSteps;
}

interface ToolLoopResult {
  stepsUsed: number;
  lastText: string;
}

async function runToolLoop(opts: {
  model: LanguageModel;
  systemPrompt: string;
  messages: ModelMessage[];
  maxSteps: number;
  startStep: number;
  ctx: ToolExecutionContext;
  providerOptions?: { openai?: { reasoningEffort?: 'low' | 'medium' | 'high' } };
  suppressTextStream?: boolean;
  abortSignal?: AbortSignal;
}): Promise<ToolLoopResult> {
  const {
    model,
    systemPrompt,
    messages,
    maxSteps,
    startStep,
    ctx,
    providerOptions,
    suppressTextStream = false,
    abortSignal,
  } = opts;
  let lastText = '';
  let localSteps = 0;

  for (let i = 0; i < maxSteps; i++) {
    if (abortSignal?.aborted) {
      throw new Error('Generation cancelled by user.');
    }

    const globalStep = startStep + i;
    localSteps = i + 1;
    const prunedMessages = pruneVisualHistory(messages, 4);

    const isReasoningModel = Boolean(providerOptions?.openai?.reasoningEffort);

    let stepText = '';
    let toolCalls: Array<{
      toolCallId: string;
      toolName: string;
      input: unknown;
    }> = [];
    let responseMessages: ModelMessage[] = [];

    try {
      const stream = streamText({
        model,
        system: systemPrompt,
        messages: prunedMessages,
        tools: agentToolDefinitions,
        ...(isReasoningModel ? {} : { temperature: 0.2 }),
        ...(providerOptions ? { providerOptions } : {}),
        abortSignal,
      });

      for await (const part of stream.fullStream) {
        if (part.type === 'text-delta') {
          stepText += part.text;
          if (!suppressTextStream) {
            ctx.emit({ type: 'text_delta', delta: part.text });
          }
        } else if (part.type === 'error') {
          const errMsg =
            part.error instanceof Error ? part.error.message : String(part.error);
          throw new Error(errMsg);
        }
      }

      toolCalls = await stream.toolCalls;
      const response = await stream.response;
      responseMessages = response.messages;
    } catch (streamErr) {
      if (abortSignal?.aborted) {
        throw streamErr;
      }
      // Fallback to non-streaming generateText if SSE stream chunk parsing fails
      const fallback = await generateText({
        model,
        system: systemPrompt,
        messages: prunedMessages,
        tools: agentToolDefinitions,
        ...(isReasoningModel ? {} : { temperature: 0.2 }),
        ...(providerOptions ? { providerOptions } : {}),
        abortSignal,
      });
      stepText = fallback.text;
      if (stepText && !suppressTextStream) {
        ctx.emit({ type: 'text_delta', delta: stepText });
      }
      toolCalls = fallback.toolCalls;
      responseMessages = fallback.response.messages;
    }

    if (stepText.trim()) {
      lastText = stepText.trim();
    }

    if (responseMessages.length > 0) {
      messages.push(...responseMessages);
    }

    if (!toolCalls || toolCalls.length === 0) {
      break;
    }

    // Execute all tool calls requested in this step concurrently
    const outcomes = await Promise.all(
      toolCalls.map(async (call) => {
        const safeArgs =
          call.input && typeof call.input === 'object'
            ? (call.input as Record<string, unknown>)
            : {};

        ctx.emit({
          type: 'tool_start',
          step: globalStep,
          toolCallId: call.toolCallId,
          toolName: call.toolName,
          args: safeArgs,
        });

        const stepCtx: ToolExecutionContext = {
          ...ctx,
          step: globalStep,
        };
        const outcome = await executeAgentTool(call.toolName, safeArgs, stepCtx);
        if (stepCtx.hasModifiedScene) ctx.hasModifiedScene = true;
        if (stepCtx.hasExportedFiles) ctx.hasExportedFiles = true;

        ctx.emit({
          type: 'tool_result',
          step: globalStep,
          toolCallId: call.toolCallId,
          toolName: call.toolName,
          summary: outcome.uiSummary,
          isError: outcome.isError,
        });

        return { call, outcome };
      })
    );

    const toolResults: ToolResultPart[] = [];
    const capturedImages: Array<{
      source: 'viewport' | 'desktop' | 'reference';
      label: string;
      base64: string;
      mediaType?: string;
    }> = [];

    for (const { call, outcome } of outcomes) {
      toolResults.push({
        type: 'tool-result',
        toolCallId: call.toolCallId,
        toolName: call.toolName,
        output: outcome.isError
          ? { type: 'error-text', value: outcome.modelTextResult }
          : { type: 'text', value: outcome.modelTextResult },
      });

      if (outcome.capturedImage) {
        capturedImages.push(outcome.capturedImage);
      }
    }

    messages.push({
      role: 'tool',
      content: toolResults,
    });

    if (capturedImages.length > 0) {
      const visualContent: UserContent = [
        {
          type: 'text',
          text: `${VISUAL_OBSERVATION_MARKER} Review the ${capturedImages
            .map((img) => img.label)
            .join(' and ')} image(s) below. Check part contact (no floating gaps), proportions, materials, lighting/shadows, and Blender UI state.`,
        },
        ...capturedImages.map((img) => ({
          type: 'image' as const,
          image: img.base64,
          mediaType: img.mediaType || 'image/png',
        })),
      ];

      messages.push({
        role: 'user',
        content: visualContent,
      });
    }
  }

  return { stepsUsed: localSteps, lastText };
}

function buildReferenceImageParts(images: ReferenceImageInput[]) {
  return images.map((img) => ({
    type: 'image' as const,
    image: img.base64,
    mediaType: img.mediaType,
  }));
}

export interface RunBlenderAgentOptions {
  prompt: string;
  images?: ReferenceImageInput[];
  mode?: BuilderMode;
  history?: ConversationHistoryTurn[];
  sandbox: BlenderSandbox;
  emit: (event: AgentStreamEvent) => void;
  abortSignal?: AbortSignal;
}

export async function runBlenderAgent({
  prompt,
  images = [],
  mode = 'standard',
  history = [],
  sandbox,
  emit,
  abortSignal,
}: RunBlenderAgentOptions): Promise<void> {
  const builderModel = getGatewayModel();
  const builderModelId = getConfiguredModelId();
  const systemPrompt = buildSystemPrompt(mode);
  const maxSteps = getMaxSteps(mode);

  const ctx: ToolExecutionContext = {
    step: 0,
    sandbox,
    referenceImages: images,
    abortSignal,
    emit,
    hasModifiedScene: false,
    hasExportedFiles: false,
  };

  const recentHistory: ModelMessage[] = history
    .filter((turn) => turn.content.trim().length > 0)
    .slice(-8)
    .map((turn): ModelMessage => ({
      role: turn.role,
      content: turn.content,
    }));

  let totalStepsUsed = 0;
  let finalText = '';

  if (mode === 'complex') {
    const plannerQaModel = getGatewayPlannerQaModel();
    const plannerQaModelId = getConfiguredPlannerQaModelId();
    const astraEffort = getConfiguredPlannerQaReasoningEffort();
    const astraProviderOptions = { openai: { reasoningEffort: astraEffort } };

    // =========================================================================
    // STAGE 1: Compact Structured Plan (openai/gpt-6.3-astra, low effort)
    // =========================================================================
    emit({
      type: 'status',
      message: `Phase 1/4 — ${plannerQaModelId} is creating a concise component plan...`,
    });

    const plannerSystem = [
      'You are a Senior 3D Technical Director for Blender.',
      'Be CONCISE and surgical. Keep every field short (1-3 sentences max).',
      'Decompose the user request (and reference image if attached) into:',
      '- mainFramework: the primary base/ground/chassis resting at Z=0 with exact (X,Y,Z) anchor coordinates.',
      '- components: 2-6 isolated Part_* sub-components that will each be built by an independent sub-agent receiving ONLY its own spec.',
      '- Set needsTurnaround=true ONLY on 1-3 complex/vague/small hero components that need a multi-view turnaround sheet.',
    ].join('\n');

    const plannerUserContent: UserContent =
      images.length > 0
        ? [
            {
              type: 'text',
              text: `User Request: ${prompt}\n\nAnalyze the attached reference image(s) and output a concise structured 3D component build plan.`,
            },
            ...buildReferenceImageParts(images),
          ]
        : `User Request: ${prompt}\n\nOutput a concise structured 3D component build plan.`;

    const { object: plan } = await generateObject({
      model: plannerQaModel,
      schema: ComplexBuildPlanSchema,
      system: plannerSystem,
      messages: [
        ...recentHistory,
        { role: 'user', content: plannerUserContent },
      ],
      providerOptions: astraProviderOptions,
      abortSignal,
    });
    totalStepsUsed += 1;

    const compactPlanMarkdown = [
      `### 1. Compact Build Plan (${plannerQaModelId})`,
      plan.summary,
      `- **Base (\`${plan.mainFramework.name}\`)**: ${plan.mainFramework.spec}`,
      ...plan.components.map(
        (c, i) =>
          `- **${i + 1}. \`${c.partName}\`** @ \`${c.anchorPoint}\`${c.needsTurnaround ? ' *(+Multi-View)*' : ''}: ${c.spec}`
      ),
      `- **Lighting**: ${plan.lightingPlan}`,
    ].join('\n');

    emit({ type: 'text_delta', delta: `${compactPlanMarkdown}\n\n` });

    // =========================================================================
    // STAGE 2A: Build Main Base / Framework (1 focused DeepSeek agent)
    // =========================================================================
    emit({
      type: 'status',
      message: `Phase 2/4 — Building base (${plan.mainFramework.name})...`,
    });
    emit({
      type: 'text_delta',
      delta: `### 2. Isolated Sub-Agents (${builderModelId})\n`,
    });

    const baseMessages: ModelMessage[] = [
      {
        role: 'user',
        content: [
          `Build ONLY the main base/framework for this scene: ${plan.summary}`,
          `Collection Name: ${plan.mainFramework.name}`,
          `Geometry & Anchor Spec: ${plan.mainFramework.spec}`,
          `Materials: ${plan.mainFramework.materials}`,
          '',
          'Clear default startup objects (Cube, Light, Camera), build this base inside its named collection, then call blender_get_scene_info so exact world bounding boxes are returned. Do NOT build any Part_* sub-components yet.',
        ].join('\n'),
      },
    ];

    const baseRes = await runToolLoop({
      model: builderModel,
      systemPrompt,
      messages: baseMessages,
      maxSteps: 4,
      startStep: totalStepsUsed + 1,
      ctx,
      suppressTextStream: true,
      abortSignal,
    });
    totalStepsUsed += baseRes.stepsUsed;
    emit({
      type: 'text_delta',
      delta: `- ✓ Built \`${plan.mainFramework.name}\`\n`,
    });

    let baseSceneSummary = '';
    try {
      const info = await sandbox.callBlenderMcp<Record<string, unknown>>(
        'get_scene_info'
      );
      baseSceneSummary = JSON.stringify(info).slice(0, 6000);
    } catch {
      baseSceneSummary = '{}';
    }

    // =========================================================================
    // STAGE 2B: N Parallel Isolated Sub-Agents (each receives ONLY its own part!)
    // =========================================================================
    emit({
      type: 'status',
      message: `Phase 2/4 — Running ${plan.components.length} isolated ${builderModelId} sub-agents in parallel...`,
    });

    const subAgentResults = await Promise.all(
      plan.components.map(async (comp, idx) => {
        const subSystemPrompt = [
          systemPrompt,
          '',
          '---',
          `# ISOLATED SUB-AGENT ROLE: ${comp.partName}`,
          'You are responsible for building ONLY your assigned component inside the live Blender scene.',
          'CRITICAL SAFETY RULES:',
          '1. NEVER delete existing objects or call select_all(action="DELETE").',
          `2. Put all objects you create into collection "${comp.partName}" using bmesh + bpy.data.meshes.new + bpy.data.objects.new (do not rely on global active selection).`,
          '3. Position your component at its assigned anchorPoint relative to the main framework.',
        ].join('\n');

        const subPromptText = [
          `Scene Context: ${plan.summary}`,
          `Main Framework Bounds (already in scene): ${baseSceneSummary}`,
          '',
          `YOUR ASSIGNED COMPONENT ONLY: ${comp.partName}`,
          `Anchor & Size: ${comp.anchorPoint}`,
          `Detailed Spec: ${comp.spec}`,
          comp.needsTurnaround
            ? `First call generate_component_turnaround(component_name="${comp.partName}", visual_description="${(comp.turnaroundPrompt || comp.spec).replace(/"/g, "'")}") to extract a multi-view turnaround sheet, then model "${comp.partName}" accurately in 3D.`
            : `Build "${comp.partName}" directly with rich bmesh/modifier geometry and Principled BSDF materials.`,
        ].join('\n');

        const subUserContent: UserContent =
          images.length > 0
            ? [
                { type: 'text', text: subPromptText },
                ...buildReferenceImageParts(images),
              ]
            : subPromptText;

        const res = await runToolLoop({
          model: builderModel,
          systemPrompt: subSystemPrompt,
          messages: [{ role: 'user', content: subUserContent }],
          maxSteps: 5,
          startStep: totalStepsUsed + 1 + idx * 5,
          ctx,
          suppressTextStream: true,
          abortSignal,
        });

        emit({
          type: 'text_delta',
          delta: `- ✓ Built \`${comp.partName}\` (${res.stepsUsed} step${res.stepsUsed === 1 ? '' : 's'})\n`,
        });

        return res;
      })
    );

    totalStepsUsed += subAgentResults.reduce((acc, r) => acc + r.stepsUsed, 0);

    // =========================================================================
    // STAGE 2C: Combine All Sub-Components & Apply Lighting
    // =========================================================================
    emit({
      type: 'status',
      message: `Phase 3/4 — Combining all components onto ${plan.mainFramework.name} & setting lighting...`,
    });

    const combineRes = await runToolLoop({
      model: builderModel,
      systemPrompt,
      messages: [
        {
          role: 'user',
          content: [
            `All sub-components (${plan.components.map((c) => c.partName).join(', ')}) have been built in the scene.`,
            `1. Call blender_get_scene_info to inspect every object's world-space bbox_min/bbox_max.`,
            `2. Run blender_execute_code to snap/align any floating gaps so every Part_* physically contacts ${plan.mainFramework.name}, parent each part cleanly to the main framework root, and configure the lighting & camera: ${plan.lightingPlan}`,
            `3. Capture blender_viewport_screenshot(view_angle="iso", render_mode="eevee") to verify the combined lit scene.`,
          ].join('\n'),
        },
      ],
      maxSteps: 4,
      startStep: totalStepsUsed + 1,
      ctx,
      suppressTextStream: true,
      abortSignal,
    });
    totalStepsUsed += combineRes.stepsUsed;
    emit({
      type: 'text_delta',
      delta: `- ✓ Combined all parts & configured lighting\n\n`,
    });

    // =========================================================================
    // STAGE 3: QA Review & Direct Revision (openai/gpt-6.3-astra, low effort)
    // =========================================================================
    emit({
      type: 'status',
      message: `Phase 4/4 — ${plannerQaModelId} is running QA & revisions...`,
    });
    emit({
      type: 'text_delta',
      delta: `### 3. QA Review & Revisions (${plannerQaModelId})\n`,
    });

    let sceneInfoJson = '{}';
    let qaShotBase64: string | null = null;

    try {
      const sceneInfo = await sandbox.callBlenderMcp<Record<string, unknown>>(
        'get_scene_info'
      );
      sceneInfoJson = JSON.stringify(sceneInfo);
    } catch {
      // continue
    }

    try {
      const qaShot = await sandbox.callBlenderMcp<BlenderViewportScreenshotResult>(
        'get_viewport_screenshot',
        {
          view_angle: 'iso',
          auto_frame: true,
          render_mode: 'eevee',
          width: 800,
          height: 600,
        }
      );
      qaShotBase64 = qaShot.image_base64;
      emit({
        type: 'screenshot',
        step: totalStepsUsed + 1,
        source: 'viewport',
        label: 'QA Inspection Render (iso · EEVEE)',
        imageBase64: qaShot.image_base64,
      });
    } catch {
      // continue
    }

    const qaSystemPrompt = [
      systemPrompt,
      '',
      '---',
      '# QA & REVISION DIRECTOR ROLE',
      'Compare the current Blender scene & lit EEVEE render against the original prompt, reference image(s), and QA checklist.',
      'Fix any missing parts, floating gaps, wrong proportions, or weak lighting directly with blender_execute_code, re-verify with blender_viewport_screenshot(render_mode="eevee"), and ALWAYS call blender_export_files at the end.',
    ].join('\n');

    const qaUserParts: Array<
      | { type: 'text'; text: string }
      | { type: 'image'; image: string; mediaType: string }
    > = [
      {
        type: 'text',
        text: [
          `Original User Prompt: ${prompt}`,
          `Scene Summary: ${plan.summary}`,
          `QA Checklist:\n${plan.qaChecklist.map((q) => `- ${q}`).join('\n')}`,
          '',
          `Scene Info:\n${sceneInfoJson.slice(0, 10000)}`,
          '',
          'Inspect the attached QA render (and original reference image if provided), fix any defects directly in Blender, and call blender_export_files.',
        ].join('\n'),
      },
      ...buildReferenceImageParts(images),
    ];

    if (qaShotBase64) {
      qaUserParts.push({
        type: 'image',
        image: qaShotBase64,
        mediaType: 'image/png',
      });
    }

    const qaBudget = Math.max(maxSteps - totalStepsUsed, 6);
    try {
      const qaRes = await runToolLoop({
        model: plannerQaModel,
        systemPrompt: qaSystemPrompt,
        messages: [{ role: 'user', content: qaUserParts }],
        maxSteps: qaBudget,
        startStep: totalStepsUsed + 1,
        ctx,
        providerOptions: astraProviderOptions,
        abortSignal,
      });
      totalStepsUsed += qaRes.stepsUsed;
      if (qaRes.lastText) {
        finalText = qaRes.lastText;
      }
    } catch (qaErr) {
      if (abortSignal?.aborted) {
        throw qaErr;
      }
      const msg = qaErr instanceof Error ? qaErr.message : String(qaErr);
      emit({
        type: 'text_delta',
        delta: `\n\n*(QA phase ended early: ${msg} — exporting current scene...)*\n`,
      });
    }
  } else {
    // =========================================================================
    // STANDARD MODE: Fast Single-Model Loop (deepseek/deepseek-v4.1-flash-1214)
    // =========================================================================
    const initialUserContent: UserContent =
      images.length > 0
        ? [
            {
              type: 'text',
              text: `${prompt}\n\n[User Reference Image(s) Attached]: Study the attached reference image(s) carefully for silhouette, proportions, materials, and lighting.`,
            },
            ...buildReferenceImageParts(images),
          ]
        : prompt;

    const messages: ModelMessage[] = [
      ...recentHistory,
      {
        role: 'user',
        content: initialUserContent,
      },
    ];

    const stdRes = await runToolLoop({
      model: builderModel,
      systemPrompt,
      messages,
      maxSteps,
      startStep: 1,
      ctx,
      abortSignal,
    });
    totalStepsUsed = stdRes.stepsUsed;
    finalText = stdRes.lastText;
  }

  // Guarantee exported .glb and .blend exist if geometry was modified
  if (ctx.hasModifiedScene && !ctx.hasExportedFiles) {
    emit({
      type: 'status',
      message: 'Auto-exporting final verified model.glb and model.blend...',
    });
    try {
      const exported = await sandbox.callBlenderMcp<BlenderExportResult>(
        'export_files',
        { include_lights_cameras: false }
      );
      emit({
        type: 'export_ready',
        sandboxId: sandbox.id,
        glbSizeBytes: exported.glb_size_bytes,
        blendSizeBytes: exported.blend_size_bytes,
        exportedObjects: exported.exported_objects,
        timestamp: Date.now(),
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      emit({
        type: 'status',
        message: `Auto-export warning: ${msg}`,
      });
    }
  }

  emit({
    type: 'done',
    stepsUsed: totalStepsUsed,
    finalText,
  });
}
