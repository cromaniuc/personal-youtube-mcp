import type { ConsentDescription } from '@cloudflare/workers-oauth-provider';
import { MCP_SCOPE } from './mcp-scopes.ts';

const escapeHtml = (text: string) => text.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

export function consentPage(info: ConsentDescription, handle: string): string {
  const client = escapeHtml(info.clientName);
  const domain = info.clientDomain
    ? `Verified client domain: ${escapeHtml(info.clientDomain)}`
    : 'The displayed client name is self-declared.';
  const loopbackWarning = info.redirectIsLoopback
    ? '<p>Warning: a local app on your computer receives this authorization.</p>'
    : '';
  const scopes = escapeHtml(info.scope.join(', ') || MCP_SCOPE);
  return [
    `<!doctype html>`,
    `<html lang="en">`,
    `<head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">`,
    `<title>Authorize YouTube and Notebook MCP</title>`,
    `</head><body>`,
    `<main>`,
    `<h1>Authorize YouTube and Notebook access</h1>`,
    `<p>Client: <strong>${client}</strong>. ${domain}</p>`,
    `<p>Authorization is sent to <strong>${escapeHtml(info.redirectHost)}</strong>.</p>`,
    `${loopbackWarning}`,
    `<p>Requested scopes: ${scopes}. Choose the access you grant. YouTube access is always read-only: playlists, subscriptions and video metadata. Notebook access additionally permits listing notebooks, creating new ones, importing YouTube video links into new or existing notebooks and checking source status. Google grants the notebook scope, but the server does not expose notebook deletion, renaming or other editing tools. Both options support refresh authorization between sessions.</p>`,
    `<form method="post" action="/authorize">`,
    `<input type="hidden" name="handle" value="${escapeHtml(handle)}">`,
    `<button name="decision" value="approve_notebook">Allow YouTube + Notebook creation</button> `,
    `<button name="decision" value="approve">Allow YouTube only</button> `,
    `<button name="decision" value="deny">Deny</button>`,
    `</form></main></body></html>`,
  ].join('');
}
