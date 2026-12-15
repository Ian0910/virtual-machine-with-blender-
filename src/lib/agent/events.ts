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
      source: 'viewport' | 'desktop' | 'reference';
      label: string;
      imageBase64: string;
      mediaType?: string;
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
