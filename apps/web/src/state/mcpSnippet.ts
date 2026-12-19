/** The client configuration an AI agent needs to reach the bundled MCP server. */
export interface McpClientConfig {
  mcpServers: Record<string, { command: string; args: string[] }>;
}

/**
 * Builds the configuration text pasted into an MCP client. A placeholder path would create a junk
 * folder on the user's machine, so the workspace is the real folder the desktop app offers.
 */
export function buildMcpSnippet(launcherPath: string, workspace: string): string {
  const folder = workspace.trim();
  const config: McpClientConfig = {
    mcpServers: {
      '3d-builder': {
        command: launcherPath,
        args: folder ? ['--workspace', folder] : [],
      },
    },
  };
  return JSON.stringify(config, null, 2);
}
