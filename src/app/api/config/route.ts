import { NextResponse } from 'next/server';
import { getEnvConfigStatus } from '@/lib/sandbox';

export const dynamic = 'force-dynamic';

export async function GET() {
  return NextResponse.json(getEnvConfigStatus());
}
