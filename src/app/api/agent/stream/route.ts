import { NextRequest } from 'next/server';
import {
  AgentStreamEvent,
  ConversationHistoryTurn,
  ReferenceImageInput,
} from '@/lib/agent/events';
import { runBlenderAgent } from '@/lib/agent/runner';
import { connectBlenderSandbox, createBlenderSandbox } from '@/lib/sandbox';
import type { BuilderMode } from '@/lib/skills-loader';

export const dynamic = 'force-dynamic';
export const maxDuration = 300;

interface StreamRequestBody {
  prompt?: string;
  images?: ReferenceImageInput[];
  mode?: BuilderMode;
  sandboxId?: string | null;
  history?: ConversationHistoryTurn[];
}

export async function POST(req: NextRequest) {
  const body = (await req.json()) as StreamRequestBody;
  const images = Array.isArray(body.images)
    ? body.images.filter((img) => img && typeof img.base64 === 'string' && img.base64.length > 0).slice(0, 4)
    : [];
  const prompt =
    body.prompt?.trim() ||
    (images.length > 0
      ? 'Build a detailed 3D Blender model matching the attached reference image(s).'
      : '');

  if (!prompt) {
    return new Response(
      JSON.stringify({ type: 'error', message: 'Prompt or reference image is required.' }) + '\n',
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
            message: `Reconnecting to Blender VM (${body.sandboxId})...`,
          });
          sandbox = await connectBlenderSandbox(body.sandboxId);
          await sandbox.ensureBlenderReady((msg) =>
            emit({ type: 'status', message: msg })
          );
        } else {
          sandbox = await createBlenderSandbox((msg) =>
            emit({ type: 'status', message: msg })
          );
          emit({
            type: 'sandbox_ready',
            sandboxId: sandbox.id,
            streamUrl: sandbox.streamUrl,
            provider: sandbox.provider,
          });
        }

        const mode: BuilderMode =
          images.length > 0 || body.mode === 'complex' ? 'complex' : 'standard';

        emit({
          type: 'status',
          message:
            images.length > 0
              ? 'Reference Image + Complex Mode (30 steps): Analyzing components & building in parallel...'
              : mode === 'complex'
              ? 'Complex Mode (30 steps): Planning & parallel component build with deepseek/deepseek-v4.1-flash-1214...'
              : 'AI agent (deepseek/deepseek-v4.1-flash-1214) is building in Blender...',
        });

        await runBlenderAgent({
          prompt,
          images,
          mode,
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
