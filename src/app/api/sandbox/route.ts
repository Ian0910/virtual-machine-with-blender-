import { NextRequest, NextResponse } from 'next/server';
import { connectBlenderSandbox, createBlenderSandbox } from '@/lib/sandbox';

export const dynamic = 'force-dynamic';
export const maxDuration = 300;

export async function POST() {
  try {
    const sandbox = await createBlenderSandbox();
    return NextResponse.json({
      sandboxId: sandbox.id,
      streamUrl: sandbox.streamUrl,
      provider: sandbox.provider,
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return NextResponse.json({ error: message }, { status: 500 });
  }
}

export async function DELETE(req: NextRequest) {
  try {
    const { sandboxId } = (await req.json()) as { sandboxId?: string };
    if (!sandboxId) {
      return NextResponse.json(
        { error: 'sandboxId is required' },
        { status: 400 }
      );
    }
    const sandbox = await connectBlenderSandbox(sandboxId);
    await sandbox.kill();
    return NextResponse.json({ ok: true });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
