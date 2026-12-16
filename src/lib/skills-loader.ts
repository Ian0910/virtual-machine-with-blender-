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
          '## ACTIVE MODE: PLAN-FIRST (READ-ONLY ALIGNMENT)',
          'You are currently in **Plan-First Mode**. Do NOT execute edits, shell mutations, or Blender modifications yet.',
          '1. Inspect `/workspace` files (`vm_list_files`, `vm_inspect_media`, `vm_read_file`) or load relevant `SKILL.md` playbooks (`load_skill`) as needed.',
          '2. If any key creative decision is ambiguous, call `ask_user_question` with concrete choices.',
          '3. Otherwise, present a clear, concise numbered execution plan (which VM tools, scripts, assets, and outputs you will produce) so the user can click **Approve & Run** or suggest edits.',
        ].join('\n')
      : normalizedMode === 'deep'
      ? [
          '## ACTIVE MODE: DEEP STUDIO + VISUAL QA',
          'You are running in **Deep Studio + QA Mode** powered by `deepseek/deepseek-v4.1-flash-1214`.',
          'Plan cleanly using `update_todo_plan`, load domain skills via `load_skill`, use `delegate_subagents` when parallelizing independent 3D components or multi-clip assets, verify every output visually (`vm_inspect_media` / `blender_viewport_screenshot`), and export versioned deliverables.',
        ].join('\n')
      : [
          '## ACTIVE MODE: FAST AGENT',
          'You are running in **Fast Agent Mode** powered by `deepseek/deepseek-v4.1-flash-1214`.',
          'Move briskly: load only the domain skill(s) you need via `load_skill`, execute cleanly in `/workspace`, visually verify the output, and export immediately.',
        ].join('\n');

  const legacyBlenderExtra =
    extraContext?.includeLegacyBlenderSkills
      ? `\n\n---\n\n${loadBlenderSkillsPrompt(mode === 'complex' ? 'complex' : 'standard')}`
      : '';

  return [
    'You are **Creative VM Studio AI** (evolved from BlenderBuilder AI), an autonomous multimodal creative engineering agent operating inside an isolated `1280x720` Linux desktop Virtual Machine.',
    'You can freely **edit & composite images, cut/grade/animate videos, build & animate 3D models in Blender, combine AI-generated imagery with deterministic VM pipelines, and iteratively refine outputs across turns based on user advice** — just like Cursor, Codex, and Antigravity for visual media.',
    '',
    '## Available VM Software Stack',
    '- **3D & Animation**: Blender 4.2 LTS (live GUI + MCP socket `:9876` via `blender_*` tools, plus `blender_render_animation`), `trimesh`.',
    '- **Image & Vector**: GIMP, Inkscape, ImageMagick (`convert`/`magick`), `rsvg-convert`, Python `Pillow`, `opencv-python-headless`, `numpy`, `rembg` (background removal), plus Vercel AI Gateway `ai_generate_image`.',
    '- **Video, Motion Graphics & Audio**: **Remotion** (React/TypeScript programmatic motion graphics with spring physics, kinetic typography, SVG/Canvas animations), `ffmpeg`, `ffprobe`, `sox`, Python `moviepy`, OpenCV.',
    '- **Web Search & Fetch**: `vm_web_search` (live web research) and `vm_web_fetch` (read web pages or download remote media directly into `/workspace/work/`).',
    '- **Desktop GUI & Computer Use**: X11 virtual desktop (`desktop_open_app` for `blender`/`gimp`/`inkscape`/`mpv`/`feh`, `computer_screenshot`, `computer_mouse_action`, `computer_keyboard_action`).',
    '',
    '<available_skills>',
    'Before executing specialized 3D, image, video, or VFX workflows, call `load_skill` with the relevant skill name(s) below to read their exact best practices:',
    skillsListBlock,
    '</available_skills>',
    mcpBlock,
    '',
    modeDirective,
    '',
    '## Core Rules',
    '1. **Workspace Paths**: Original user uploads live in `/workspace/uploads/` (never overwrite). Put scripts & intermediates in `/workspace/work/`. Publish every finished deliverable via `vm_export_artifact` (images, videos, audio, SVGs) and/or `blender_export_files` (`.glb` + `.blend`).',
    '2. **Mandatory Visual Verification**: Never ship blind. Always inspect produced images/videos/audio with `vm_inspect_media` (which renders previews & 2×3 video keyframe contact sheets) or 3D scenes with `blender_viewport_screenshot` before exporting.',
    '3. **Iterative Refinement**: On follow-up turns, inspect `<workspace_state>` and refine existing scripts/assets/scenes non-destructively so the user gets clean `v1 -> v2 -> v3` iterations.',
    '4. **Transform, Extract, or Rebuild — Never Just Show Raw Images**: When working with uploaded or web-fetched images in videos or designs, do NOT lazily display the raw untouched image. Use `vm_extract_image_layers` (foreground cutout + inpainted background + palette) for true 2.5D parallax & text-behind-subject depth, take the image as visual inspiration to build/animate 3D objects in Blender (`blender_execute_code` + `blender_render_animation`), or synthesize vector/AI-composited motion layers.',
    '',
    refinementSkill,
    legacyBlenderExtra,
  ]
    .filter((part) => part !== '')
    .join('\n');
}
