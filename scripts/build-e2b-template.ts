/**
 * Helper script to build the custom pre-baked E2B Desktop Blender template.
 * Usage:
 *   npm run vm:build-e2b
 *
 * Requires E2B CLI (`npm i -g @e2b/cli`) or runs `npx @e2b/cli template build` inside `./vm`.
 */
import { execSync } from 'node:child_process';
import path from 'node:path';

const vmDir = path.resolve(process.cwd(), 'vm');

console.log('Building custom E2B Desktop template with Blender 4.2 LTS + Blender MCP Addon...');
console.log(`Working directory: ${vmDir}\n`);

try {
  execSync('npx --yes @e2b/cli template build -d e2b.Dockerfile -n blender-builder-desktop --cpu-count 2 --memory-mb 2048', {
    cwd: vmDir,
    stdio: 'inherit',
  });
  console.log('\nTemplate built! Copy the generated template_id from vm/e2b.toml into E2B_TEMPLATE_ID in your .env.local.');
} catch (error) {
  console.error('\nFailed to build E2B template. Ensure E2B_API_KEY is set or run `npx @e2b/cli auth login` first.');
  process.exit(1);
}
