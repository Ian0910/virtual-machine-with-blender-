import { NextRequest } from 'next/server';
import {
  AgentStreamEvent,
  ConversationHistoryTurn,
  ExportedArtifact,
  ReferenceImageInput,
} from '@/lib/agent/events';
import { runCreativeAgent } from '@/lib/agent/runner';
import {
  connectCreativeSandbox,
  createCreativeSandbox,
  normalizeWorkspacePath,
} from '@/lib/sandbox';
import {
  type BuilderMode,
  normalizeStudioMode,
} from '@/lib/skills-loader';

export const dynamic = 'force-dynamic';
export const maxDuration = 300;

interface StreamRequestBody {
  prompt?: string;
  images?: ReferenceImageInput[];
  uploadedPaths?: string[];
  artifactsHistory?: ExportedArtifact[];
  mode?: BuilderMode;
  sandboxId?: string | null;
  history?: ConversationHistoryTurn[];
}

export async function POST(req: NextRequest) {
  const body = (await req.json()) as StreamRequestBody;
  const images = Array.isArray(body.images)
    ? body.images
        .filter(
          (img) => img && typeof img.base64 === 'string' && img.base64.length > 0
        )
        .slice(0, 4)
    : [];
  const uploadedPaths = Array.isArray(body.uploadedPaths)
    ? body.uploadedPaths.filter((p): p is string => typeof p === 'string' && p.trim().length > 0)
    : [];
  const artifactsHistory = Array.isArray(body.artifactsHistory)
    ? body.artifactsHistory
    : [];

  const prompt =
    body.prompt?.trim() ||
    (images.length > 0 || uploadedPaths.length > 0
      ? 'Inspect the attached media file(s) and enhance or build according to their contents.'
      : '');

  if (!prompt) {
    return new Response(
      JSON.stringify({
        type: 'error',
        message: 'Prompt or attached media file is required.',
      }) + '\n',
      {
        status: 400,
        headers: { 'Content-Type': 'application/x-ndjson; charset=utf-8' },
      }
    );
  }

  const encoder = new TextEncoder();

  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      const emit = (event: AgentStreamEvent) => {
        try {
          controller.enqueue(encoder.encode(JSON.stringify(event) + '\n'));
        } catch {
          // Stream may already be closed if client disconnected
        }
      };

      try {
        let sandbox;
        if (body.sandboxId) {
          emit({
            type: 'status',
            message: `Reconnecting to Creative VM (${body.sandboxId})...`,
          });
          sandbox = await connectCreativeSandbox(body.sandboxId);
          await sandbox.ensureWorkspaceReady((msg) =>
            emit({ type: 'status', message: msg })
          );
        } else {
          sandbox = await createCreativeSandbox((msg) =>
            emit({ type: 'status', message: msg })
          );
          emit({
            type: 'sandbox_ready',
            sandboxId: sandbox.id,
            streamUrl: sandbox.streamUrl,
            provider: sandbox.provider,
          });
        }

        // Automatically stage inline pasted/dropped images into /workspace/uploads/
        // so VM image/video tools can edit them directly as real files too
        const stagedPaths = [...uploadedPaths];
        for (let i = 0; i < images.length; i++) {
          const img = images[i];
          const ext = img.mediaType === 'image/png' ? '.png' : '.jpg';
          const rawName = img.name
            ? img.name.replace(/[^a-zA-Z0-9._-]/g, '_')
            : `pasted_${Date.now()}_${i + 1}${ext}`;
          const targetPath = normalizeWorkspacePath(`/workspace/uploads/${rawName}`);
          if (!stagedPaths.includes(targetPath)) {
            try {
              const rawBytes = Buffer.from(
                img.base64.replace(/^data:[^;]+;base64,/, ''),
                'base64'
              );
              await sandbox.writeWorkspaceFile(targetPath, rawBytes);
              stagedPaths.push(targetPath);
            } catch {
              // Non-fatal; image is still passed inline to the model
            }
          }
        }

        const studioMode = normalizeStudioMode(body.mode);

        await runCreativeAgent({
          prompt,
          images,
          uploadedPaths: stagedPaths,
          artifactsHistory,
          mode: studioMode,
          history: body.history || [],
          sandbox,
          emit,
          abortSignal: req.signal,
        });
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        emit({ type: 'error', message });
      } finally {
        try {
          controller.close();
        } catch {
          // ignore
        }
      }
    },
  });

  return new Response(stream, {
    headers: {
      'Content-Type': 'application/x-ndjson; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
    },
  });
}
