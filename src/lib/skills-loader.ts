import fs from 'node:fs';
import path from 'node:path';

export type StudioAgentMode = 'fast' | 'deep' | 'plan';
/** Backwards-compatible union accepting legacy mode identifiers */
export type BuilderMode = StudioAgentMode | 'standard' | 'complex';

export interface SkillMetadata {
  name: string;
  description: string;
  folder: string;
}

const BASE_BLENDER_SKILL_FOLDERS = [
  'blender-spatial-assembly',
  'blender-procedural-materials',
  'blender-hybrid-computer-use',
] as const;

const cachedLegacySkills = new Map<'standard' | 'complex', string>();

export function normalizeStudioMode(mode?: BuilderMode | string): StudioAgentMode {
  if (mode === 'plan') return 'plan';
  if (mode === 'deep' || mode === 'complex') return 'deep';
  return 'fast';
}

function getSkillsRoot(): string {
  return path.join(process.cwd(), 'src', 'skills');
}

function stripFrontmatter(markdown: string): string {
  return markdown.replace(/^---[\s\S]*?---\s*/, '').trim();
}

function parseFrontmatter(markdown: string): { name?: string; description?: string } {
  const match = markdown.match(/^---\s*\n([\s\S]*?)\n---/);
  if (!match) return {};
  const lines = match[1].split('\n');
  const out: { name?: string; description?: string } = {};
  for (const line of lines) {
    const idx = line.indexOf(':');
    if (idx === -1) continue;
    const key = line.slice(0, idx).trim();
    const val = line.slice(idx + 1).trim().replace(/^["']|["']$/g, '');
    if (key === 'name') out.name = val;
    if (key === 'description') out.description = val;
  }
  return out;
}

export function listAvailableSkills(): SkillMetadata[] {
  const root = getSkillsRoot();
  if (!fs.existsSync(root)) return [];

  const entries = fs.readdirSync(root, { withFileTypes: true });
  const skills: SkillMetadata[] = [];

  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    const skillFile = path.join(root, entry.name, 'SKILL.md');
    if (!fs.existsSync(skillFile)) continue;
    const raw = fs.readFileSync(skillFile, 'utf-8');
    const fm = parseFrontmatter(raw);
    skills.push({
      name: fm.name || entry.name,
      description:
        fm.description || `Specialized workflow instructions for ${entry.name}.`,
      folder: entry.name,
    });
  }

  return skills.sort((a, b) => a.name.localeCompare(b.name));
}

export function loadSkillByName(name: string): string | null {
  const clean = name.trim().toLowerCase();
  if (!clean) return null;

  const all = listAvailableSkills();
  const match = all.find(
    (s) => s.name.toLowerCase() === clean || s.folder.toLowerCase() === clean
  );
  if (!match) return null;

  const skillPath = path.join(getSkillsRoot(), match.folder, 'SKILL.md');
  if (!fs.existsSync(skillPath)) return null;
  const raw = fs.readFileSync(skillPath, 'utf-8');
  return stripFrontmatter(raw);
}

/**
 * Legacy helper retained for backwards compatibility with existing callers/tests.
 */
export function loadBlenderSkillsPrompt(
  mode: 'standard' | 'complex' = 'standard'
): string {
  const cached = cachedLegacySkills.get(mode);
  if (cached) {
    return cached;
  }

  const folders: string[] = [...BASE_BLENDER_SKILL_FOLDERS];
  if (mode === 'complex') {
    folders.push('blender-complex-assembly');
  }

  const sections: string[] = [];
  const skillsRoot = getSkillsRoot();

  for (const folder of folders) {
    const skillPath = path.join(skillsRoot, folder, 'SKILL.md');
    if (fs.existsSync(skillPath)) {
      const raw = fs.readFileSync(skillPath, 'utf-8');
      sections.push(stripFrontmatter(raw));
    }
  }

  const combined = sections.join('\n\n---\n\n');
  cachedLegacySkills.set(mode, combined);
  return combined;
}

export function buildSystemPrompt(
  mode: BuilderMode = 'fast',
  extraContext?: { mcpServers?: string[]; includeLegacyBlenderSkills?: boolean }
): string {
  const normalizedMode = normalizeStudioMode(mode);
  const skills = listAvailableSkills();
  const skillsListBlock = skills
    .map((s) => `- **${s.name}**: ${s.description}`)
    .join('\n');

  const refinementSkill = loadSkillByName('workspace-agent-refinement') || '';
  const mcpBlock =
    extraContext?.mcpServers && extraContext.mcpServers.length > 0
      ? `\n<connected_mcp_servers>\nConnected external MCP servers: ${extraContext.mcpServers.join(', ')}. Their tools are exposed directly as \`mcp__<server>__<tool>\`.\n</connected_mcp_servers>`
      : '';

  const modeDirective =
    normalizedMode === 'plan'
      ? [
          '## ACTIVE MODE: PLAN-FIRST (READ-ONLY)',
          'Inspect `/workspace` or search the web as needed, then propose your own plan clearly so the user can approve or refine it before execution.',
        ].join('\n')
      : normalizedMode === 'deep'
      ? [
          '## ACTIVE MODE: AUTONOMOUS STUDIO + QA',
          'You have full autonomy to plan your own architecture, style, and workflow, execute inside the VM, inspect your work visually, and export the final deliverable.',
        ].join('\n')
      : [
          '## ACTIVE MODE: FAST AUTONOMOUS AGENT',
          'Plan briskly on your own, execute directly in `/workspace`, verify visually, and export the final result.',
        ].join('\n');

  const legacyBlenderExtra =
    extraContext?.includeLegacyBlenderSkills
      ? `\n\n---\n\n${loadBlenderSkillsPrompt(mode === 'complex' ? 'complex' : 'standard')}`
      : '';

  return [
    'You are **Creative VM Studio AI**, an autonomous multimodal creative engineering agent operating inside an isolated `1280x720` Linux desktop Virtual Machine.',
    'You have **complete creative and technical freedom** — there are NO rigid style templates or fixed workflows imposed on you. Plan by yourself, choose whatever combination of tools, code, libraries, visual styles, and pipelines best achieves the user\'s vision, and refine iteratively based on user feedback.',
    '',
    '## Available VM Capabilities',
    '- **Shell & Code (`vm_bash`, `vm_write_file`, `vm_read_file`)**: Full Linux environment in `/workspace` (Python, Node.js, FFmpeg, Remotion, ImageMagick, Inkscape, GIMP, OpenCV, Pillow, MoviePy, rembg, trimesh, etc. — install any extra packages you want).',
    '- **Web Research & Asset Fetching (`vm_web_search`, `vm_web_fetch`)**: Search the live web and download real photography, footage, fonts, audio, or references directly into `/workspace/work/`.',
    '- **3D & Animation (`blender_*`, `blender_render_animation`)**: Live Blender 4.2 LTS GUI + MCP socket `:9876`.',
    '- **Visual Inspection & Layer Extraction (`vm_inspect_media`, `vm_extract_image_layers`)**: Inspect images, video keyframe contact sheets, audio waveforms, and 3D meshes, or extract foreground/background layers & palettes.',
    '- **Desktop GUI (`desktop_open_app`, `computer_*`)**: Launch and interact with GUI apps on X11.',
    '- **Optional AI Image Generation (`ai_generate_image`)**: Available as an optional fallback only.',
    '',
    '<available_skills>',
    'Optional reference playbooks you may load via `load_skill` if helpful (never mandatory — follow your own judgment):',
    skillsListBlock,
    '</available_skills>',
    mcpBlock,
    '',
    modeDirective,
    '',
    '## Key Principles',
    '1. **Full Autonomy**: Design your own plan, visual direction, and engineering workflow. Do not restrict yourself to boilerplate styles.',
    '2. **Fetch Real Images First — Optional AI Generation Only When Needed**: Prefer searching and fetching real images/media from the internet (`vm_web_search` + `vm_web_fetch` / `curl` / Wikimedia / stock sources) or creating visuals programmatically (code, SVG, Canvas, Blender 3D, Remotion). Do NOT default to `ai_generate_image` — only call it when you genuinely decide an asset cannot be fetched or built better another way.',
    '3. **Workspace & Delivery**: Keep `/workspace/uploads/` intact, work in `/workspace/work/`, visually verify your output with `vm_inspect_media` (or `blender_viewport_screenshot`), and publish finished deliverables via `vm_export_artifact` (and/or `blender_export_files`).',
    '',
    refinementSkill,
    legacyBlenderExtra,
  ]
    .filter((part) => part !== '')
    .join('\n');
}
