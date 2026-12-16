import fs from 'node:fs';
import path from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { SSEClientTransport } from '@modelcontextprotocol/sdk/client/sse.js';
import { jsonSchema, tool, type ToolSet } from 'ai';

export interface McpServerConfig {
  transport?: 'stdio' | 'http' | 'sse';
  command?: string;
  args?: string[];
  env?: Record<string, string>;
  url?: string;
  headers?: Record<string, string>;
  disabled?: boolean;
}

export interface McpConfigFile {
  mcpServers: Record<string, McpServerConfig>;
}

export interface McpServerStatus {
  name: string;
  transport: 'stdio' | 'http' | 'sse';
  target: string;
  enabled: boolean;
}

export interface ActiveMcpSession {
  serverNames: string[];
  aiTools: ToolSet;
  callTool: (
    namespacedToolName: string,
    args: Record<string, unknown>
  ) => Promise<{ text: string; isError?: boolean }>;
  close: () => Promise<void>;
}

function sanitizeId(raw: string): string {
  return raw.replace(/[^a-zA-Z0-9_-]/g, '_');
}

export function loadMcpServerConfigs(): Record<string, McpServerConfig> {
  const merged: Record<string, McpServerConfig> = {};

  const configPath = path.join(process.cwd(), 'mcp.config.json');
  if (fs.existsSync(configPath)) {
    try {
      const raw = JSON.parse(fs.readFileSync(configPath, 'utf-8')) as Partial<McpConfigFile>;
      if (raw.mcpServers && typeof raw.mcpServers === 'object') {
        Object.assign(merged, raw.mcpServers);
      }
    } catch {
      // Ignore malformed config file rather than crashing app startup
    }
  }

  const envJson = process.env.MCP_SERVERS_JSON?.trim();
  if (envJson) {
    try {
      const parsed = JSON.parse(envJson) as
        | Partial<McpConfigFile>
        | Record<string, McpServerConfig>;
      const source =
        parsed &&
        typeof parsed === 'object' &&
        'mcpServers' in parsed &&
        parsed.mcpServers &&
        typeof parsed.mcpServers === 'object'
          ? (parsed.mcpServers as Record<string, McpServerConfig>)
          : (parsed as Record<string, McpServerConfig>);
      Object.assign(merged, source);
    } catch {
      // Ignore invalid MCP_SERVERS_JSON
    }
  }

  return merged;
}

export function getConfiguredMcpServerSummary(): McpServerStatus[] {
  const configs = loadMcpServerConfigs();
  return Object.entries(configs).map(([name, cfg]) => {
    const transport: 'stdio' | 'http' | 'sse' =
      cfg.transport || (cfg.url ? 'http' : 'stdio');
    const target = cfg.url || [cfg.command, ...(cfg.args || [])].filter(Boolean).join(' ');
    return {
      name,
      transport,
      target,
      enabled: !cfg.disabled,
    };
  });
}

export async function connectConfiguredMcpServers(): Promise<ActiveMcpSession> {
  const configs = loadMcpServerConfigs();
  const entries = Object.entries(configs).filter(([, cfg]) => !cfg.disabled);

  const clients: Array<{ name: string; client: Client }> = [];
  const aiTools: ToolSet = {};
  const toolRouting = new Map<string, { client: Client; originalName: string }>();

  for (const [serverName, cfg] of entries) {
    try {
      const transportType: 'stdio' | 'http' | 'sse' =
        cfg.transport || (cfg.url ? 'http' : 'stdio');

      const client = new Client({
        name: 'creative-vm-studio',
        version: '0.2.0',
      });

      if (transportType === 'stdio') {
        if (!cfg.command) continue;
        const transport = new StdioClientTransport({
          command: cfg.command,
          args: cfg.args || [],
          env: {
            ...(Object.fromEntries(
              Object.entries(process.env).filter(([, v]) => typeof v === 'string')
            ) as Record<string, string>),
            ...(cfg.env || {}),
          },
        });
        await client.connect(transport);
      } else if (transportType === 'sse') {
        if (!cfg.url) continue;
        const transport = new SSEClientTransport(new URL(cfg.url), {
          requestInit: cfg.headers ? { headers: cfg.headers } : undefined,
        });
        await client.connect(transport);
      } else {
        if (!cfg.url) continue;
        const transport = new StreamableHTTPClientTransport(new URL(cfg.url), {
          requestInit: cfg.headers ? { headers: cfg.headers } : undefined,
        });
        await client.connect(transport);
      }

      const listed = await client.listTools();
      clients.push({ name: serverName, client });

      for (const mcpTool of listed.tools || []) {
        const namespaced = `mcp__${sanitizeId(serverName)}__${sanitizeId(mcpTool.name)}`;
        toolRouting.set(namespaced, {
          client,
          originalName: mcpTool.name,
        });

        const schemaObj =
          mcpTool.inputSchema && typeof mcpTool.inputSchema === 'object'
            ? (mcpTool.inputSchema as Record<string, unknown>)
            : { type: 'object', properties: {} };

        aiTools[namespaced] = tool({
          description: `[MCP:${serverName}] ${mcpTool.description || mcpTool.name}`,
          inputSchema: jsonSchema(schemaObj as Parameters<typeof jsonSchema>[0]),
        });
      }
    } catch {
      // Skip unreachable MCP server without blocking built-in VM tools
    }
  }

  return {
    serverNames: clients.map((c) => c.name),
    aiTools,
    async callTool(namespacedToolName, args) {
      const route = toolRouting.get(namespacedToolName);
      if (!route) {
        return {
          text: `MCP tool "${namespacedToolName}" is not connected.`,
          isError: true,
        };
      }
      const res = await route.client.callTool({
        name: route.originalName,
        arguments: args,
      });
      const content = Array.isArray(res.content) ? res.content : [];
      const textParts = content
        .map((c: unknown) => {
          if (c && typeof c === 'object' && 'text' in c && typeof (c as { text?: unknown }).text === 'string') {
            return (c as { text: string }).text;
          }
          return JSON.stringify(c);
        })
        .join('\n');
      return {
        text: textParts || JSON.stringify(res),
        isError: Boolean(res.isError),
      };
    },
    async close() {
      await Promise.allSettled(clients.map((c) => c.client.close()));
    },
  };
}
