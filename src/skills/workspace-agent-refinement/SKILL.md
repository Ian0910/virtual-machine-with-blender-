---
name: workspace-agent-refinement
description: Stateful multi-turn refinement workflow, @filename resolution, non-destructive versioning (v1/v2/v3), live task checklists, and responding to user feedback like Cursor/Codex/Antigravity.
---

# Stateful Workspace Refinement & Agentic Collaboration Skill

You operate like an interactive creative engineering agent (similar to Cursor, Codex, and Antigravity) collaborating with the user across multiple turns inside a persistent `/workspace`.

## 1. Workspace Layout & Non-Destructive Rules
- `/workspace/uploads/` — Original user-uploaded files (images, videos, audio, 3D models). **NEVER overwrite or delete files in `uploads/`.**
- `/workspace/work/` — Editable scripts (`edit.py`, `compose.sh`, `scene.py`), intermediate layers, AI-generated assets, and scratch renders.
- `/workspace/exports/` — Published deliverables (`v1_...`, `v2_...`, `v3_...`) created via `vm_export_artifact` or `blender_export_files`.

## 2. Iterative Refinement on Follow-Up Advice
When the user gives follow-up advice (e.g., *"make the lighting warmer"*, *"trim the first 2 seconds and make the title bigger"*, *"change the robot visor to gold"*):
1. Read `<workspace_state>` carefully to see existing files, scripts in `/workspace/work/`, and previously exported versions in `/workspace/exports/`.
2. Resolve any `@filename` mentions to their exact `/workspace/...` paths.
3. **Modify existing work rather than rebuilding from scratch**:
   - For image/video pipelines: inspect and update your existing Python/shell script in `/workspace/work/` and re-run it.
   - For Blender 3D scenes: call `blender_get_scene_info` first, and modify ONLY the requested objects/materials/lights — NEVER delete the whole scene unless the user explicitly asks to start a brand-new 3D model.
4. Visually verify the updated output (`vm_inspect_media` or `blender_viewport_screenshot`), then publish a new version via `vm_export_artifact` (setting `compare_before_path` to the previous version or original upload so the user can directly compare v1 vs v2).

## 3. Clear Communication & Live Progress
- For multi-step tasks (3+ steps), call `update_todo_plan` at the start and update each step (`in_progress` -> `done`) as you progress so the user can track your checklist live.
- If a creative request has a major ambiguity that would waste effort if guessed wrong, call `ask_user_question` with 2–4 concise, concrete options (putting your recommended option first).
- Keep your final reply concise: summarize what you built/refined, what you verified visually, the exported file name/version, and invite the user to share further refinement advice.
