export const MCP_SCOPE = 'mcp:read';
export const NOTEBOOK_MCP_SCOPE = 'mcp:notebook';
export const READ_SCOPES = [MCP_SCOPE, 'offline_access'];
export const SCOPES = [...READ_SCOPES, NOTEBOOK_MCP_SCOPE];

export function mcpScopes(notebookAuthorized: boolean): string[] {
  return notebookAuthorized ? SCOPES : READ_SCOPES;
}
