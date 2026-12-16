import { NextResponse } from 'next/server';
import { getConfiguredMcpServerSummary } from '@/lib/mcp/manager';
import { getEnvConfigStatus } from '@/lib/sandbox';
import { listAvailableSkills } from '@/lib/skills-loader';

export const dynamic = 'force-dynamic';

export async function GET() {
  return NextResponse.json({
    ...getEnvConfigStatus(),
    skills: listAvailableSkills(),
    mcpServers: getConfiguredMcpServerSummary(),
  });
}
