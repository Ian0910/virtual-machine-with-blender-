import path from 'node:path';
import { NextRequest, NextResponse } from 'next/server';
import {
  connectCreativeSandbox,
  guessMimeType,
  normalizeWorkspacePath,
} from '@/lib/sandbox';

export const dynamic = 'force-dynamic';
export const maxDuration = 120;

function sanitizeUploadName(rawName: string): string {
  const base = path.posix.basename(rawName || `upload_${Date.now()}.bin`);
  return base.replace(/[^a-zA-Z0-9._-]/g, '_') || `upload_${Date.now()}.bin`;
}

export async function GET(
  req: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  try {
    const { id } = await context.params;
    const rawPath = req.nextUrl.searchParams.get('path');
    const sandbox = await connectCreativeSandbox(id);

    if (!rawPath) {
      const files = await sandbox.listWorkspaceFiles();
      return NextResponse.json({ files });
    }

    const safePath = normalizeWorkspacePath(rawPath);
    const bytes = await sandbox.readWorkspaceFile(safePath);
    const total = bytes.byteLength;
    const contentType = guessMimeType(safePath);
    const filename = path.posix.basename(safePath);
    const download = req.nextUrl.searchParams.get('download') === '1';
    const disposition = `${download ? 'attachment' : 'inline'}; filename="${filename}"`;

    // Support HTTP Range requests (206 Partial Content) for smooth HTML5 video/audio seeking
    const rangeHeader = req.headers.get('range');
    if (rangeHeader && !download) {
      const match = rangeHeader.match(/bytes=(\d*)-(\d*)/);
      if (match) {
        const start = match[1] ? parseInt(match[1], 10) : 0;
        const end = match[2] ? Math.min(parseInt(match[2], 10), total - 1) : total - 1;

        if (!Number.isNaN(start) && !Number.isNaN(end) && start <= end && start < total) {
          const slice = bytes.subarray(start, end + 1);
          return new NextResponse(Buffer.from(slice), {
            status: 206,
            headers: {
              'Content-Type': contentType,
              'Content-Length': String(slice.byteLength),
              'Content-Range': `bytes ${start}-${end}/${total}`,
              'Accept-Ranges': 'bytes',
              'Content-Disposition': disposition,
              'Cache-Control': 'no-store',
            },
          });
        }
      }
    }

    return new NextResponse(Buffer.from(bytes), {
      status: 200,
      headers: {
        'Content-Type': contentType,
        'Content-Length': String(total),
        'Accept-Ranges': 'bytes',
        'Content-Disposition': disposition,
        'Cache-Control': 'no-store',
      },
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return NextResponse.json({ error: message }, { status: 404 });
  }
}

export async function POST(
  req: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  try {
    const { id } = await context.params;
    const sandbox = await connectCreativeSandbox(id);
    await sandbox.ensureWorkspaceReady();

    const formData = await req.formData();
    const rawFolder = String(formData.get('folder') || 'uploads').trim();
    const folder =
      rawFolder === 'work' || rawFolder === 'exports' ? rawFolder : 'uploads';

    const uploadedEntries = [];
    const fileItems = formData.getAll('files');

    for (const item of fileItems) {
      if (!(item instanceof File)) continue;
      const safeName = sanitizeUploadName(item.name);
      const destPath = normalizeWorkspacePath(`/workspace/${folder}/${safeName}`);
      const buf = new Uint8Array(await item.arrayBuffer());
      const entry = await sandbox.writeWorkspaceFile(destPath, buf);
      uploadedEntries.push(entry);
    }

    if (uploadedEntries.length === 0) {
      return NextResponse.json(
        { error: 'No files provided in multipart form field "files".' },
        { status: 400 }
      );
    }

    const allFiles = await sandbox.listWorkspaceFiles();
    return NextResponse.json({
      uploaded: uploadedEntries,
      files: allFiles,
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
