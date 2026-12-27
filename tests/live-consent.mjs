import assert from 'node:assert/strict';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
const base = process.env.MCP_BASE_URL;
assert.ok(base, 'Set MCP_BASE_URL to the deployed Worker URL');
const { version } = JSON.parse(await readFile('package.json', 'utf8'));
let deployed = false;
for (let attempt = 0; attempt < 8; attempt++) {
  const metadata = await fetch(new URL('/.well-known/oauth-authorization-server', base), {
    cache: 'no-store',
  });
  if (metadata.ok && (await metadata.json()).scopes_supported?.includes('mcp:notebook')) {
    const root = await fetch(base, { cache: 'no-store' });
    if (root.ok && (await root.text()).includes(`MCP v${version}.`)) {
      deployed = true;
      break;
    }
  }
  await new Promise((resolve) => setTimeout(resolve, 3000));
}
assert.ok(
  deployed,
  'Expected MCP version and Notebook OAuth scope were not visible after deployment propagation',
);
for (const decision of ['approve', 'approve_notebook']) {
  const url = new URL('/authorize', base);
  const challenge = createHash('sha256')
    .update(randomBytes(32).toString('base64url'))
    .digest('base64url');
  Object.entries({
    client_id: 'https://claude.ai/oauth/mcp-oauth-client-metadata',
    redirect_uri: 'https://claude.ai/api/mcp/auth_callback',
    response_type: 'code',
    scope: 'mcp:read offline_access',
    state: randomUUID(),
    code_challenge: challenge,
    code_challenge_method: 'S256',
    resource: base + '/mcp',
  }).forEach(([key, value]) => url.searchParams.set(key, value));
  const consent = await fetch(url, { redirect: 'manual' });
  assert.equal(consent.status, 200, 'Production should render the verified Claude CIMD consent');
  assert.match(
    consent.headers.get('content-security-policy') ?? '',
    /form-action 'self' https:\/\/accounts\.google\.com https:\/\/claude\.ai;/,
  );
  assert.equal(consent.headers.get('referrer-policy'), 'same-origin');
  const html = await consent.text();
  assert.match(html, /value="approve_notebook"/);
  const handle = html.match(/name="handle" value="([^"]+)"/)?.[1];
  assert.ok(handle, 'Consent transaction handle is present');
  const cookieHeader = consent.headers
    .getSetCookie()
    .find((value) => value.startsWith('__Host-oauth-consent-'));
  assert.ok(cookieHeader, 'Production returns the browser-bound consent cookie');
  assert.match(cookieHeader, /; Secure; HttpOnly; SameSite=Lax;/);
  const cookie = cookieHeader.split(';')[0];
  const result = await fetch(new URL('/authorize', base), {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded', cookie: cookie, origin: base },
    body: new URLSearchParams({ handle, decision }),
    redirect: 'manual',
  });
  if (result.status !== 302) {
    const body = await result.text();
    const reason = body.match(/^AUTH_[A-Z_]+:/)?.[0] ?? 'unexpected response';
    throw Error(`Production consent failed: HTTP ${result.status}, ${reason}`);
  }
  const google = new URL(result.headers.get('location'));
  assert.equal(google.origin, 'https://accounts.google.com');
  assert.equal(google.searchParams.get('redirect_uri'), base + '/callback');
  assert.equal(
    google.searchParams.get('scope'),
    decision === 'approve_notebook'
      ? 'https://www.googleapis.com/auth/youtube.readonly https://www.googleapis.com/auth/notebook'
      : 'https://www.googleapis.com/auth/youtube.readonly',
  );
  assert.equal(google.searchParams.get('code_challenge_method'), 'S256');
  assert.ok(
    result.headers.getSetCookie().some((value) => value.startsWith('__Host-oauth-upstream-')),
    'Production sets the upstream browser binding',
  );
}
console.log(
  'Production Claude CIMD consent passed for YouTube-only and YouTube + Notebook: browser-bound cookies, exact Google scopes, PKCE. No Google account was accessed.',
);
