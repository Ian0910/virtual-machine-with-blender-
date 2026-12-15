import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { NextRequest, NextResponse } from 'next/server';

export const dynamic = 'force-dynamic';

function getLatestExportDir(): string {
  return (
    process.env.LATEST_EXPORT_DIR?.trim() ||
    path.join(os.tmpdir(), 'blender-builder-latest')
  );
}

export async function GET(req: NextRequest) {
  const dir = getLatestExportDir();
  const glbPath = path.join(dir, 'model.glb');
  const blendPath = path.join(dir, 'model.blend');
  const format = req.nextUrl.searchParams.get('format') || 'info';

  if (format === 'info') {
    const hasGlb = fs.existsSync(glbPath);
    const hasBlend = fs.existsSync(blendPath);
    return NextResponse.json({
      available: hasGlb,
      glbSizeBytes: hasGlb ? fs.statSync(glbPath).size : 0,
      blendSizeBytes: hasBlend ? fs.statSync(blendPath).size : 0,
      updatedAt: hasGlb ? fs.statSync(glbPath).mtimeMs : 0,
    });
  }

  const isBlend = format === 'blend';
  const targetPath = isBlend ? blendPath : glbPath;
  if (!fs.existsSync(targetPath)) {
    return NextResponse.json(
      { error: 'No cached export found.' },
      { status: 404 }
    );
  }

  const bytes = fs.readFileSync(targetPath);
  const filename = isBlend ? 'blender-model.blend' : 'blender-model.glb';
  const contentType = isBlend
    ? 'application/x-blender'
    : 'model/gltf-binary';
  const inline = req.nextUrl.searchParams.get('inline') === '1';

  return new NextResponse(bytes, {
    status: 200,
    headers: {
      'Content-Type': contentType,
      'Content-Length': String(bytes.byteLength),
      'Content-Disposition': `${inline ? 'inline' : 'attachment'}; filename="${filename}"`,
      'Cache-Control': 'no-store',
    },
  });
}
