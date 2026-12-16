import type { MediaKind, WorkspaceFileEntry } from '@/lib/sandbox/types';

export interface TodoStepItem {
  id: string;
  title: string;
  status: 'pending' | 'in_progress' | 'done';
}

export interface ExportedArtifact {
  id: string;
  version: number;
  filename: string;
  path: string;
  kind: Exclude<MediaKind, 'code'>;
  mimeType: string;
  sizeBytes: number;
  label: string;
  compareBeforePath?: string;
  companionBlendPath?: string;
  metadata?: Record<string, unknown>;
  timestamp: number;
}

export interface AgentQuestionPayload {
  question: string;
  options: string[];
  recommendedIndex?: number;
}

export type AgentStreamEvent =
  | {
      type: 'status';
      message: string;
    }
  | {
      type: 'sandbox_ready';
      sandboxId: string;
      streamUrl: string | null;
      provider: 'e2b' | 'docker';
    }
  | {
      type: 'text_delta';
      delta: string;
    }
  | {
      type: 'tool_start';
      step: number;
      toolCallId: string;
      toolName: string;
      args: Record<string, unknown>;
    }
  | {
      type: 'tool_result';
      step: number;
      toolCallId: string;
      toolName: string;
      summary: string;
      isError?: boolean;
    }
  | {
      type: 'screenshot';
      step: number;
      source: 'viewport' | 'desktop' | 'reference' | 'media';
      label: string;
      imageBase64: string;
      mediaType?: string;
    }
  | {
      type: 'todo_updated';
      steps: TodoStepItem[];
    }
  | {
      type: 'artifact_exported';
      sandboxId: string;
      artifact: ExportedArtifact;
    }
  | {
      type: 'workspace_updated';
      files: WorkspaceFileEntry[];
    }
  | {
      type: 'plan_proposed';
      summary: string;
      approvedPrompt: string;
      steps: string[];
    }
  | {
      type: 'question_asked';
      payload: AgentQuestionPayload;
    }
  | {
      type: 'export_ready';
      sandboxId: string;
      glbSizeBytes: number;
      blendSizeBytes: number;
      exportedObjects: string[];
      timestamp: number;
    }
  | {
      type: 'error';
      message: string;
    }
  | {
      type: 'done';
      stepsUsed: number;
      finalText: string;
    };

export interface ReferenceImageInput {
  base64: string;
  mediaType: string;
  name?: string;
}

export interface ConversationHistoryTurn {
  role: 'user' | 'assistant';
  content: string;
}
