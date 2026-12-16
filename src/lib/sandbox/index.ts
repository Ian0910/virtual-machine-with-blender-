import { DockerBlenderSandbox } from './docker-provider';
import { E2bBlenderSandbox } from './e2b-provider';
import { CreativeSandbox, VMProviderType } from './types';

export * from './types';

export function getConfiguredVmProvider(): VMProviderType {
  const raw = process.env.VM_PROVIDER?.trim().toLowerCase();
  return raw === 'docker' ? 'docker' : 'e2b';
}

export function getEnvConfigStatus() {
  const vmProvider = getConfiguredVmProvider();
  const hasAiGatewayKey = Boolean(process.env.AI_GATEWAY_API_KEY?.trim());
  const hasE2bKey = Boolean(process.env.E2B_API_KEY?.trim());
  const hasCustomTemplate = Boolean(process.env.E2B_TEMPLATE_ID?.trim());
  const modelId =
    process.env.AI_MODEL?.trim() || 'deepseek/deepseek-v4.1-flash-1214';
  const plannerQaModelId =
    process.env.PLANNER_QA_MODEL?.trim() || modelId;
  const dockerWorkerUrl =
    process.env.DOCKER_VM_WORKER_URL?.trim() || 'http://localhost:8080';

  const ready =
    hasAiGatewayKey && (vmProvider === 'docker' ? true : hasE2bKey);

  return {
    ready,
    vmProvider,
    modelId,
    plannerQaModelId,
    hasAiGatewayKey,
    hasE2bKey,
    hasCustomTemplate,
    dockerWorkerUrl,
  };
}

export async function createCreativeSandbox(
  onProgress?: (message: string) => void
): Promise<CreativeSandbox> {
  const provider = getConfiguredVmProvider();
  if (provider === 'docker') {
    const sbx = await DockerBlenderSandbox.create();
    await sbx.ensureWorkspaceReady(onProgress);
    return sbx;
  }
  return await E2bBlenderSandbox.create(onProgress);
}

export async function connectCreativeSandbox(
  sandboxId: string
): Promise<CreativeSandbox> {
  const provider = getConfiguredVmProvider();
  if (provider === 'docker' || sandboxId.startsWith('docker-')) {
    return await DockerBlenderSandbox.connect(sandboxId);
  }
  return await E2bBlenderSandbox.connect(sandboxId);
}

// Backwards-compatible aliases
export const createBlenderSandbox = createCreativeSandbox;
export const connectBlenderSandbox = connectCreativeSandbox;
