import fs from 'node:fs';
import path from 'node:path';

export type BuilderMode = 'standard' | 'complex';

const BASE_SKILL_FOLDERS = [
  'blender-spatial-assembly',
  'blender-procedural-materials',
  'blender-hybrid-computer-use',
  'blender-opencode-collaboration',
] as const;

const cachedSkills = new Map<BuilderMode, string>();

function stripFrontmatter(markdown: string): string {
  return markdown.replace(/^---[\s\S]*?---\s*/, '').trim();
}

export function loadBlenderSkillsPrompt(mode: BuilderMode = 'standard'): string {
  const cached = cachedSkills.get(mode);
  if (cached) {
    return cached;
  }

  const folders: string[] = [...BASE_SKILL_FOLDERS];
  if (mode === 'complex') {
    folders.push('blender-complex-assembly');
  }

  const sections: string[] = [];
  const skillsRoot = path.join(process.cwd(), 'src', 'skills');

  for (const folder of folders) {
    const skillPath = path.join(skillsRoot, folder, 'SKILL.md');
    if (fs.existsSync(skillPath)) {
      const raw = fs.readFileSync(skillPath, 'utf-8');
      sections.push(stripFrontmatter(raw));
    }
  }

  const combined = sections.join('\n\n---\n\n');
  cachedSkills.set(mode, combined);
  return combined;
}

export function buildSystemPrompt(mode: BuilderMode = 'standard'): string {
  const skillsContent = loadBlenderSkillsPrompt(mode);
  return [
    'You are BlenderBuilder AI, an expert 3D technical artist and computer-use agent running Blender 4.x inside an isolated 1280x720 Linux Virtual Machine.',
    'Your goal is to build accurate, visually appealing, clean 3D models from the user prompt, verify your work visually using screenshots, fix any spatial or material defects, and export ready-to-download .glb and .blend files.',
    '',
    skillsContent,
  ].join('\n');
}
