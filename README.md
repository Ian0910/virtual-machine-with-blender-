# BlenderBuilder AI — Online Lightweight Blender Computer-Use Studio

A lightweight, horizontally scalable web studio where users prompt an AI agent (`deepseek/deepseek-v4.1-flash-1214` via **Vercel AI Gateway**) to build 3D models inside **Blender running in an isolated Linux Virtual Machine**, watch the build live, preview the interactive 3D `.glb` in the browser, and download **`.glb`** + **`.blend`** files.

## Key Architecture

- **Stateless Web & Agent Tier (Next.js App Router on Vercel)**:
  - Routes multimodal tool calls through **Vercel AI Gateway** (`@ai-sdk/gateway`) to `deepseek/deepseek-v4.1-flash-1214`.
  - Uses rolling visual context pruning (retaining only the 2 latest PNG observations in full base64) so 15+ step 3D modeling & self-correction loops remain fast and token-light.
- **Hybrid Computer Use + Blender MCP Inside Isolated Linux VMs**:
  - **Blender MCP Socket Bridge (`vm/blender_mcp_addon.py`)**: Adapted from [`ahujasid/blender-mcp`](https://github.com/ahujasid/blender-mcp), runs on `127.0.0.1:9876` via `bpy.app.timers` on Blender's main UI thread for exact geometry, world-space AABB checks, viewport snapshots, and `.glb`/`.blend` exports.
  - **GUI Computer Use (`@e2b/desktop` / `xdotool`)**: Captures `1280x720` X11 desktop screenshots and executes pixel-coordinate mouse clicks, drags, scrolls, and Blender hotkeys.
  - **Embedded GitHub Blender Skills (`src/skills/*/SKILL.md`)**: Spatial assembly math, primitive bounding-box contact rules, and glTF-compatible `Principled BSDF` material patterns.
- **Dual VM Backends (`VM_PROVIDER=e2b | docker`)**:
  - `e2b` (Default): Serverless Firecracker Linux desktop microVMs via `@e2b/desktop` (auto-bootstraps Blender out of the box, or <1.5s cold boot with `npm run vm:build-e2b`).
  - `docker`: Self-hostable lightweight container (`vm/Dockerfile` + `docker-compose.yml`) with `Xvfb + Fluxbox + x11vnc + noVNC + xdotool + Blender 4.2`.

## Quick Start

1. **Configure `.env.local`** (already created from `.env.example`):
   ```env
   AI_GATEWAY_API_KEY=your_vercel_ai_gateway_key
   AI_MODEL=deepseek/deepseek-v4.1-flash-1214
   VM_PROVIDER=e2b
   E2B_API_KEY=your_e2b_api_key
   E2B_TEMPLATE_ID=
   ```

2. **Run locally**:
   ```bash
   npm run dev
   ```
   Open `http://localhost:3000`.

3. **(Optional) Pre-bake Custom E2B Template for <1.5s VM Cold Starts**:
   ```bash
   npm run vm:build-e2b
   ```
   Paste the resulting template ID into `E2B_TEMPLATE_ID` in `.env.local`.

4. **(Optional) Self-Host with Docker Instead of E2B**:
   ```bash
   docker compose up --build -d
   ```
   Set `VM_PROVIDER=docker` and `DOCKER_VM_WORKER_URL=http://localhost:8080` in `.env.local`.
