import { NextRequest, NextResponse } from 'next/server';
import { connectBlenderSandbox } from '@/lib/sandbox';

export const dynamic = 'force-dynamic';
export const maxDuration = 120;

export async function GET(
  req: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  try {
    const { id } = await context.params;
    const formatParam = req.nextUrl.searchParams.get('format');
    const format: 'glb' | 'blend' = formatParam === 'blend' ? 'blend' : 'glb';

    const sandbox = await connectBlenderSandbox(id);
    const bytes = await sandbox.readExportedFile(format);

    const filename = format === 'blend' ? 'blender-model.blend' : 'blender-model.glb';
    const contentType =
      format === 'blend' ? 'application/x-blender' : 'model/gltf-binary';
    const inline = req.nextUrl.searchParams.get('inline') === '1';

    return new NextResponse(Buffer.from(bytes), {
      status: 200,
      headers: {
        'Content-Type': contentType,
        'Content-Length': String(bytes.byteLength),
        'Content-Disposition': `${inline ? 'inline' : 'attachment'}; filename="${filename}"`,
        'Cache-Control': 'no-store',
      },
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return NextResponse.json({ error: message }, { status: 404 });
  }
}
