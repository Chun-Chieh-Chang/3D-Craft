import { describe, expect, it } from 'vitest';
import { buildMcpSnippet } from '../src/state/mcpSnippet';

describe('the MCP client configuration offered by the AI control dialog', () => {
  it('names the launcher and the folder the user chose', () => {
    const snippet = buildMcpSnippet('C:\\Program Files\\3D-Craft\\3d-craft-mcp.exe', 'C:\\Users\\me\\Documents\\3D-Craft');
    expect(JSON.parse(snippet)).toEqual({
      mcpServers: {
        '3d-craft': {
          command: 'C:\\Program Files\\3D-Craft\\3d-craft-mcp.exe',
          args: ['--workspace', 'C:\\Users\\me\\Documents\\3D-Craft'],
        },
      },
    });
  });

  it('never ships a placeholder path that would create a junk folder on the user machine', () => {
    const snippet = buildMcpSnippet('C:\\3D-Craft\\3d-craft-mcp.exe', 'C:\\Users\\me\\Documents\\3D-Craft');
    expect(snippet).not.toContain('path\\to');
    expect(snippet).not.toContain('your');
  });

  it('a blank folder leaves the working directory to the server', () => {
    const snippet = buildMcpSnippet('C:\\3D-Craft\\3d-craft-mcp.exe', '   ');
    expect(JSON.parse(snippet).mcpServers['3d-craft'].args).toEqual([]);
  });

  it('the folder is trimmed, so a copied trailing space is not a different folder', () => {
    const snippet = buildMcpSnippet('C:\\3D-Craft\\3d-craft-mcp.exe', '  C:\\work\\cad  ');
    expect(JSON.parse(snippet).mcpServers['3d-craft'].args).toEqual(['--workspace', 'C:\\work\\cad']);
  });
});
