import {
  LanguageModel,
  ModelMessage,
  ToolResultPart,
  ToolSet,
  UserContent,
  generateText,
  streamText,
} from 'ai';
import {
  BlenderExportResult,
  CreativeSandbox,
  WorkspaceFileEntry,
} from '@/lib/sandbox';
import { connectConfiguredMcpServers } from '@/lib/mcp/manager';
import {
  BuilderMode,
  StudioAgentMode,
  buildSystemPrompt,
  normalizeStudioMode,
} from '@/lib/skills-loader';
import {
  AgentStreamEvent,
  ConversationHistoryTurn,
  ExportedArtifact,
  ReferenceImageInput,
} from './events';
import {
  getConfiguredModelId,
  getConfiguredPlannerQaModelId,
  getGatewayModel,
  getGatewayPlannerQaModel,
} from './gateway';
import {
  SubAgentTaskSpec,
  ToolExecutionContext,
  agentToolDefinitions,
  executeAgentTool,
  readOnlyPlanToolDefinitions,
} from './tools';

const VISUAL_OBSERVATION_MARKER = '[Visual Observation]';

/**
 * Keeps full base64 PNG image buffers only for the `keepLatest` most recent
 * visual observation messages so multi-step creative loops stay lightweight,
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
      content: `${VISUAL_OBSERVATION_MARKER} (Earlier screenshot omitted from context window to save tokens; capture a fresh screenshot or inspect media if needed.)`,
    };
  });
}

export function resolveFileMentions(
  prompt: string,
  files: WorkspaceFileEntry[]
): WorkspaceFileEntry[] {
  const matches = prompt.match(/@([a-zA-Z0-9._/-]+)/g);
  if (!matches || matches.length === 0) return [];

  const resolved: WorkspaceFileEntry[] = [];
  const seen = new Set<string>();

  for (const raw of matches) {
    const token = raw.slice(1).toLowerCase();
    const found =
      files.find((f) => f.path.toLowerCase() === token) ||
      files.find((f) => f.path.toLowerCase().endsWith('/' + token)) ||
      files.find((f) => f.name.toLowerCase() === token);
    if (found && !seen.has(found.path)) {
      seen.add(found.path);
      resolved.push(found);
    }
  }
  return resolved;
}

export function buildWorkspaceStateSummary(opts: {
  files: WorkspaceFileEntry[];
  mentionedFiles: WorkspaceFileEntry[];
  blenderRunning: boolean;
  blenderObjectsSummary?: string;
  uploadedThisTurn?: string[];
  existingArtifacts?: ExportedArtifact[];
}): string {
  const {
    files,
    mentionedFiles,
    blenderRunning,
    blenderObjectsSummary,
    uploadedThisTurn = [],
    existingArtifacts = [],
  } = opts;

  const lines: string[] = ['<workspace_state>'];
  if (files.length === 0) {
    lines.push('Workspace /workspace is currently empty (no uploaded or exported files yet).');
  } else {
    const grouped: Record<string, WorkspaceFileEntry[]> = {
      uploads: [],
      work: [],
      exports: [],
      other: [],
    };
    for (const f of files) {
      (grouped[f.folder] || grouped.other).push(f);
    }
    for (const folder of ['uploads', 'work', 'exports', 'other'] as const) {
      if (grouped[folder].length === 0) continue;
      lines.push(`- /workspace/${folder}/:`);
      for (const f of grouped[folder].slice(0, 20)) {
        lines.push(`  - ${f.path} (${f.kind}, ${f.mimeType}, ${f.sizeBytes} bytes)`);
      }
    }
  }

  if (uploadedThisTurn.length > 0) {
    lines.push(`Newly uploaded in this turn: ${uploadedThisTurn.join(', ')}`);
  }

  if (mentionedFiles.length > 0) {
    lines.push(
      `Resolved @file mentions: ${mentionedFiles.map((f) => `@${f.name} -> ${f.path}`).join(', ')}`
    );
  }

  if (existingArtifacts.length > 0) {
    const latest = existingArtifacts[existingArtifacts.length - 1];
    lines.push(
      `Latest published artifact: v${latest.version} "${latest.label}" at ${latest.path} (${latest.kind}). Preserve prior versions and increment cleanly when refining.`
    );
  }

  if (blenderRunning) {
    lines.push(
      `Blender 4.2 GUI is RUNNING.${blenderObjectsSummary ? ` Current scene: ${blenderObjectsSummary}` : ''}`
    );
  } else {
    lines.push(
      'Blender 4.2 is standing by (not launched yet — calling any blender_* tool starts it automatically on demand).'
    );
  }

  lines.push('</workspace_state>');
  return lines.join('\n');
}

function getMaxSteps(mode: StudioAgentMode): number {
  const parsed = Number(process.env.MAX_AGENT_STEPS);
  const envSteps =
    Number.isFinite(parsed) && parsed >= 3 && parsed <= 60 ? parsed : 30;
  if (mode === 'plan') return 8;
  return mode === 'deep' ? Math.max(envSteps, 30) : Math.min(envSteps, 25);
}

interface ToolLoopResult {
  stepsUsed: number;
  lastText: string;
}

async function runToolLoop(opts: {
  model: LanguageModel;
  modelId?: string;
  systemPrompt: string;
  messages: ModelMessage[];
  tools: ToolSet;
  maxSteps: number;
  startStep: number;
  ctx: ToolExecutionContext;
  suppressTextStream?: boolean;
  abortSignal?: AbortSignal;
}): Promise<ToolLoopResult> {
  const {
    model,
    modelId = '',
    systemPrompt,
    messages,
    tools,
    maxSteps,
    startStep,
    ctx,
    suppressTextStream = false,
    abortSignal,
  } = opts;
  const isReasoningModel = /^(openai\/)?(gpt-6|gpt-5|o1|o3|o4)/i.test(modelId);
  let lastText = '';
  let localSteps = 0;

  for (let i = 0; i < maxSteps; i++) {
    if (abortSignal?.aborted) {
      throw new Error('Generation cancelled by user.');
    }

    const globalStep = startStep + i;
    localSteps = i + 1;
    const prunedMessages = pruneVisualHistory(messages, 4);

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
        tools,
        ...(isReasoningModel ? {} : { temperature: 0.2 }),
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
      const fallback = await generateText({
        model,
        system: systemPrompt,
        messages: prunedMessages,
        tools,
        ...(isReasoningModel ? {} : { temperature: 0.2 }),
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
        if (stepCtx.hasModifiedWorkspace) ctx.hasModifiedWorkspace = true;
        if (stepCtx.askedQuestion) ctx.askedQuestion = true;
        if (stepCtx.nextArtifactVersion !== undefined) {
          ctx.nextArtifactVersion = Math.max(
            ctx.nextArtifactVersion ?? 1,
            stepCtx.nextArtifactVersion
          );
        }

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
      source: 'viewport' | 'desktop' | 'reference' | 'media';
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
            .join(' and ')} visual observation(s) below. Verify quality, framing, alignment, typography, colors, motion keyframes, and fix any flaws before exporting.`,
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

    if (ctx.askedQuestion) {
      break;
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

export interface RunCreativeAgentOptions {
  prompt: string;
  images?: ReferenceImageInput[];
  uploadedPaths?: string[];
  artifactsHistory?: ExportedArtifact[];
  mode?: BuilderMode;
  history?: ConversationHistoryTurn[];
  sandbox: CreativeSandbox;
  emit: (event: AgentStreamEvent) => void;
  abortSignal?: AbortSignal;
}

export async function runCreativeAgent({
  prompt,
  images = [],
  uploadedPaths = [],
  artifactsHistory = [],
  mode = 'fast',
  history = [],
  sandbox,
  emit,
  abortSignal,
}: RunCreativeAgentOptions): Promise<void> {
  const studioMode = normalizeStudioMode(mode);
  const agentModel = getGatewayModel();
  const agentModelId = getConfiguredModelId();
  const qaModel = getGatewayPlannerQaModel();
  const qaModelId = getConfiguredPlannerQaModelId();
  const maxSteps = getMaxSteps(studioMode);

  // Connect any pluggable external MCP servers configured in mcp.config.json / MCP_SERVERS_JSON
  const mcpSession = await connectConfiguredMcpServers();

  try {
    const workspaceFiles = await sandbox.listWorkspaceFiles().catch(() => []);
    emit({ type: 'workspace_updated', files: workspaceFiles });

    const blenderRunning = await sandbox.isBlenderRunning().catch(() => false);
    let blenderObjectsSummary = '';
    if (blenderRunning) {
      try {
        const sceneInfo = await sandbox.callBlenderMcp<{
          objects_count?: number;
          objects?: Array<{ name: string; type: string }>;
        }>('get_scene_info');
        const names = (sceneInfo.objects || [])
          .slice(0, 20)
          .map((o) => `${o.name}(${o.type})`)
          .join(', ');
        blenderObjectsSummary = `${sceneInfo.objects_count ?? 0} objects [${names}]`;
      } catch {
        // ignore
      }
    }

    const mentionedFiles = resolveFileMentions(prompt, workspaceFiles);
    const workspaceStateBlock = buildWorkspaceStateSummary({
      files: workspaceFiles,
      mentionedFiles,
      blenderRunning,
      blenderObjectsSummary,
      uploadedThisTurn: uploadedPaths,
      existingArtifacts: artifactsHistory,
    });

    const highestExistingVersion = artifactsHistory.reduce(
      (max, a) => Math.max(max, a.version || 0),
      0
    );

    const systemPrompt = buildSystemPrompt(studioMode, {
      mcpServers: mcpSession.serverNames,
    });

    const fullTools: ToolSet = {
      ...agentToolDefinitions,
      ...mcpSession.aiTools,
    };

    const subAgentTools: ToolSet = { ...fullTools };
    delete subAgentTools.delegate_subagents;
    delete subAgentTools.ask_user_question;

    const ctx: ToolExecutionContext = {
      step: 0,
      sandbox,
      referenceImages: images,
      abortSignal,
      emit,
      hasModifiedScene: false,
      hasExportedFiles: false,
      hasModifiedWorkspace: false,
      nextArtifactVersion: highestExistingVersion + 1,
      exportedArtifacts: [],
      askedQuestion: false,
      mcpSession,
    };

    ctx.runSubAgents = async (tasks: SubAgentTaskSpec[]) => {
      emit({
        type: 'status',
        message: `Running ${tasks.length} parallel ${agentModelId} sub-agent${tasks.length === 1 ? '' : 's'}...`,
      });
      const results = await Promise.all(
        tasks.map(async (task, idx) => {
          const subSys = [
            systemPrompt,
            '',
            '---',
            `# SUB-AGENT ASSIGNMENT: ${task.name}${task.role ? ` (${task.role})` : ''}`,
            'Execute ONLY your assigned slice safely. Never delete unrelated files in /workspace or unrelated Blender objects/collections.',
          ].join('\n');

          const subUserContent: UserContent =
            images.length > 0
              ? [
                  {
                    type: 'text',
                    text: `${workspaceStateBlock}\n\nAssigned Task (${task.name}):\n${task.instructions}`,
                  },
                  ...buildReferenceImageParts(images),
                ]
              : `${workspaceStateBlock}\n\nAssigned Task (${task.name}):\n${task.instructions}`;

          const res = await runToolLoop({
            model: agentModel,
            modelId: agentModelId,
            systemPrompt: subSys,
            messages: [{ role: 'user', content: subUserContent }],
            tools: subAgentTools,
            maxSteps: 6,
            startStep: ctx.step + 1 + idx * 6,
            ctx,
            suppressTextStream: true,
            abortSignal,
          });

          return `### Sub-Agent \`${task.name}\` (${res.stepsUsed} steps)\n${res.lastText || 'Completed.'}`;
        })
      );
      return results.join('\n\n');
    };

    const recentHistory: ModelMessage[] = history
      .filter((turn) => turn.content.trim().length > 0)
      .slice(-10)
      .map((turn): ModelMessage => ({
        role: turn.role,
        content: turn.content,
      }));

    const enrichedPromptText = [
      workspaceStateBlock,
      '',
      `User Request: ${prompt}`,
      images.length > 0
        ? '\n[Inline Reference Image(s) Attached]: Study the attached visual references carefully (they have also been staged in /workspace/uploads/ for direct editing if needed).'
        : '',
    ]
      .filter(Boolean)
      .join('\n');

    const initialUserContent: UserContent =
      images.length > 0
        ? [
            { type: 'text', text: enrichedPromptText },
            ...buildReferenceImageParts(images),
          ]
        : enrichedPromptText;

    const messages: ModelMessage[] = [
      ...recentHistory,
      { role: 'user', content: initialUserContent },
    ];

    let totalStepsUsed = 0;
    let finalText = '';

    if (studioMode === 'plan') {
      emit({
        type: 'status',
        message: `Plan-First Mode (${agentModelId}): Inspecting workspace and drafting execution plan...`,
      });

      const planRes = await runToolLoop({
        model: agentModel,
        modelId: agentModelId,
        systemPrompt,
        messages,
        tools: readOnlyPlanToolDefinitions,
        maxSteps,
        startStep: 1,
        ctx,
        abortSignal,
      });

      totalStepsUsed = planRes.stepsUsed;
      finalText = planRes.lastText;

      if (!ctx.askedQuestion && finalText) {
        const extractedSteps = finalText
          .split('\n')
          .map((line) => line.trim())
          .filter((line) => /^(\d+[.)]|[-*])\s+/.test(line))
          .map((line) => line.replace(/^(\d+[.)]|[-*])\s+/, ''))
          .slice(0, 8);

        emit({
          type: 'plan_proposed',
          summary: finalText.split('\n')[0]?.replace(/^#+\s*/, '') || 'Proposed Execution Plan',
          approvedPrompt: `Execute the approved plan:\n\n${finalText}`,
          steps: extractedSteps,
        });
      }
    } else if (studioMode === 'deep') {
      emit({
        type: 'status',
        message: `Deep Studio + QA (${agentModelId}): Planning, building, and verifying in VM...`,
      });

      const buildBudget = Math.max(maxSteps - 6, 16);
      const buildRes = await runToolLoop({
        model: agentModel,
        modelId: agentModelId,
        systemPrompt,
        messages,
        tools: fullTools,
        maxSteps: buildBudget,
        startStep: 1,
        ctx,
        abortSignal,
      });

      totalStepsUsed += buildRes.stepsUsed;
      finalText = buildRes.lastText;

      // Phase 2: Automatic Visual QA & Revision Pass (runs when outputs were produced and no question paused the loop)
      const producedArtifacts = ctx.exportedArtifacts || [];
      if (
        !ctx.askedQuestion &&
        (producedArtifacts.length > 0 || ctx.hasModifiedScene)
      ) {
        emit({
          type: 'status',
          message: `Deep Studio QA Pass (${qaModelId}): Inspecting output quality & refining defects...`,
        });

        const latestArtifact = producedArtifacts[producedArtifacts.length - 1];
        const qaPromptLines = [
          '### Visual QA & Revision Check',
          `Original User Request: ${prompt}`,
          latestArtifact
            ? `Latest Exported Artifact: ${latestArtifact.path} (v${latestArtifact.version}, ${latestArtifact.kind}, "${latestArtifact.label}")`
            : 'Blender 3D scene was modified.',
          '',
          'Inspect the result visually (`vm_inspect_media` on the exported image/video, or `blender_viewport_screenshot(render_mode="eevee")` if 3D).',
          '- If everything matches the user request cleanly with no defects, respond concisely confirming the QA check passed (do NOT re-export unchanged files).',
          '- If you spot ANY defect (misalignment, clipped text, bad color/lighting, audio/frame issues, floating 3D parts), fix it directly now, re-verify visually, and export a refined version.',
        ].join('\n');

        const qaMessages: ModelMessage[] = [
          ...messages.slice(-6),
          { role: 'user', content: qaPromptLines },
        ];

        try {
          const qaRes = await runToolLoop({
            model: qaModel,
            modelId: qaModelId,
            systemPrompt,
            messages: qaMessages,
            tools: fullTools,
            maxSteps: 6,
            startStep: totalStepsUsed + 1,
            ctx,
            abortSignal,
          });
          totalStepsUsed += qaRes.stepsUsed;
          if (qaRes.lastText) {
            finalText = qaRes.lastText;
          }
        } catch (qaErr) {
          if (abortSignal?.aborted) throw qaErr;
          const msg = qaErr instanceof Error ? qaErr.message : String(qaErr);
          emit({
            type: 'status',
            message: `QA check note: ${msg}`,
          });
        }
      }
    } else {
      // FAST AGENT MODE
      emit({
        type: 'status',
        message: `Fast Agent (${agentModelId}) is working inside the Creative VM...`,
      });

      const fastRes = await runToolLoop({
        model: agentModel,
        modelId: agentModelId,
        systemPrompt,
        messages,
        tools: fullTools,
        maxSteps,
        startStep: 1,
        ctx,
        abortSignal,
      });
      totalStepsUsed = fastRes.stepsUsed;
      finalText = fastRes.lastText;
    }

    // Guarantee exported .glb and .blend exist if Blender geometry was modified without explicit export
    if (ctx.hasModifiedScene && !ctx.hasExportedFiles && studioMode !== 'plan') {
      emit({
        type: 'status',
        message: 'Auto-exporting final verified 3D model (.glb + .blend)...',
      });
      try {
        const version = ctx.nextArtifactVersion ?? 1;
        const basename = `v${version}_model`;
        const exported = await sandbox.callBlenderMcp<BlenderExportResult>(
          'export_files',
          {
            include_lights_cameras: false,
            output_dir: '/workspace/exports',
            basename,
          }
        );
        const ts = Date.now();
        emit({
          type: 'export_ready',
          sandboxId: sandbox.id,
          glbSizeBytes: exported.glb_size_bytes,
          blendSizeBytes: exported.blend_size_bytes,
          exportedObjects: exported.exported_objects,
          timestamp: ts,
        });
        emit({
          type: 'artifact_exported',
          sandboxId: sandbox.id,
          artifact: {
            id: `art-${ts}-v${version}`,
            version,
            filename: `${basename}.glb`,
            path: exported.glb_path || `/workspace/exports/${basename}.glb`,
            kind: '3d',
            mimeType: 'model/gltf-binary',
            sizeBytes: exported.glb_size_bytes,
            label: `3D Model v${version}`,
            companionBlendPath:
              exported.blend_path || `/workspace/exports/${basename}.blend`,
            metadata: {
              exported_objects: exported.exported_objects,
              blend_size_bytes: exported.blend_size_bytes,
            },
            timestamp: ts,
          },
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
  } finally {
    await mcpSession.close().catch(() => {});
  }
}

/** Backwards-compatible alias */
export const runBlenderAgent = runCreativeAgent;
export type RunBlenderAgentOptions = RunCreativeAgentOptions;
