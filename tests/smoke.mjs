import { Miniflare, convertV4MiniflareOptions } from 'miniflare';
import assert from 'node:assert/strict';
const base = 'https://personal-youtube-mcp.test.workers.dev';
const mf = new Miniflare(
  convertV4MiniflareOptions({
    modules: true,
    scriptPath: '.build/index.js',
    compatibilityDate: '2026-12-27',
    compatibilityFlags: ['nodejs_compat', 'global_fetch_strictly_public'],
    bindings: {
      MCP_BASE_URL: base,
      ALLOWED_CHANNEL_ID: 'UC1234567890123456789012',
      GOOGLE_CLIENT_ID: 'test-id',
      GOOGLE_CLIENT_SECRET: 'never-real',
    },
    kvNamespaces: ['OAUTH_KV'],
  }),
);
try {
  const unauth = await mf.dispatchFetch(base + '/mcp', {
    method: 'POST',
    headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
  });
  assert.equal(unauth.status, 401);
  assert.match(unauth.headers.get('www-authenticate') ?? '', /resource_metadata=/);
  const resource = await mf.dispatchFetch(base + '/.well-known/oauth-protected-resource/mcp');
  assert.equal(resource.status, 200);
  assert.equal((await resource.json()).resource, base + '/mcp');
  const metadata = await mf.dispatchFetch(base + '/.well-known/oauth-authorization-server');
  assert.equal(metadata.status, 200);
  const config = await metadata.json();
  assert.equal(config.issuer, base);
  assert.equal(config.token_endpoint, base + '/token');
  assert.ok(config.scopes_supported.includes('mcp:read'));
  assert.ok(config.scopes_supported.includes('mcp:notebook'));
  const registration = await mf.dispatchFetch(base + '/register', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      client_name: 'Test client <script>',
      redirect_uris: ['https://example.com/callback'],
      token_endpoint_auth_method: 'none',
      grant_types: ['authorization_code', 'refresh_token'],
      response_types: ['code'],
    }),
  });
  assert.equal(registration.status, 201);
  const client = await registration.json();
  const auth = new URL(base + '/authorize');
  Object.entries({
    client_id: client.client_id,
    redirect_uri: 'https://example.com/callback',
    response_type: 'code',
    scope: 'mcp:read',
    state: 'test-state',
    code_challenge: 'o9nTQBSvDLYvZGRO5c1-O0fFGT4rkXwkwjBMiBPmREk',
    code_challenge_method: 'S256',
    resource: base + '/mcp',
  }).forEach(([k, v]) => auth.searchParams.set(k, v));
  const consent = await mf.dispatchFetch(auth.href, { redirect: 'manual' });
  assert.equal(consent.status, 200);
  assert.match(consent.headers.get('content-security-policy') ?? '', /frame-ancestors 'none'/);
  assert.match(
    consent.headers.get('content-security-policy') ?? '',
    /form-action 'self' https:\/\/accounts\.google\.com https:\/\/example\.com;/,
  );
  assert.equal(consent.headers.get('referrer-policy'), 'same-origin');
  const html = await consent.text();
  assert.ok(!html.includes('<script>'));
  assert.match(html, /example\.com/);
  const handle = html.match(/name="handle" value="([^"]+)"/)?.[1];
  assert.ok(handle);
  const cookie = consent.headers.get('set-cookie')?.split(';')[0];
  assert.ok(cookie);
  const foreignOrigin = await mf.dispatchFetch(base + '/authorize', {
    method: 'POST',
    headers: {
      'content-type': 'application/x-www-form-urlencoded',
      cookie: cookie,
      origin: 'https://attacker.example',
    },
    body: new URLSearchParams({ handle, decision: 'approve' }),
    redirect: 'manual',
  });
  assert.equal(foreignOrigin.status, 403);
  assert.equal(await foreignOrigin.text(), 'Invalid origin.');
  const nullOrigin = await mf.dispatchFetch(base + '/authorize', {
    method: 'POST',
    headers: {
      'content-type': 'application/x-www-form-urlencoded',
      cookie: cookie,
      origin: 'null',
    },
    body: new URLSearchParams({ handle, decision: 'approve' }),
    redirect: 'manual',
  });
  assert.equal(nullOrigin.status, 403);
  const unbound = await mf.dispatchFetch(base + '/authorize', {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded', origin: base },
    body: new URLSearchParams({ handle, decision: 'approve' }),
    redirect: 'manual',
  });
  assert.ok(unbound.status >= 400);
  assert.equal(unbound.headers.get('location'), null);
  assert.match(await unbound.text(), /^AUTH_COOKIE_MISSING:/);
  const denied = await mf.dispatchFetch(base + '/authorize', {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded', cookie: cookie, origin: base },
    body: new URLSearchParams({ handle, decision: 'deny' }),
    redirect: 'manual',
  });
  assert.equal(denied.status, 302);
  const location = new URL(denied.headers.get('location'));
  assert.equal(location.origin, 'https://example.com');
  assert.equal(location.searchParams.get('error'), 'access_denied');
  assert.equal(location.searchParams.get('state'), 'test-state');
  const replay = await mf.dispatchFetch(base + '/authorize', {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded', cookie: cookie, origin: base },
    body: new URLSearchParams({ handle, decision: 'approve' }),
    redirect: 'manual',
  });
  assert.equal(replay.status, 400);
  assert.match(await replay.text(), /^AUTH_TRANSACTION_UNAVAILABLE:/);
  const approvalConsent = await mf.dispatchFetch(auth.href, { redirect: 'manual' });
  assert.equal(approvalConsent.status, 200);
  const approvalHandle = (await approvalConsent.text()).match(
    /name=\"handle\" value=\"([^\"]+)\"/,
  )?.[1];
  const approvalCookie = approvalConsent.headers.get('set-cookie')?.split(';')[0];
  assert.ok(approvalHandle);
  assert.ok(approvalCookie);
  const approved = await mf.dispatchFetch(base + '/authorize', {
    method: 'POST',
    headers: {
      'content-type': 'application/x-www-form-urlencoded',
      cookie: approvalCookie,
      origin: base,
    },
    body: new URLSearchParams({ handle: approvalHandle, decision: 'approve' }),
    redirect: 'manual',
  });
  assert.equal(approved.status, 302);
  const google = new URL(approved.headers.get('location'));
  assert.equal(google.origin, 'https://accounts.google.com');
  assert.equal(google.searchParams.get('redirect_uri'), base + '/callback');
  assert.equal(
    google.searchParams.get('scope'),
    'https://www.googleapis.com/auth/youtube.readonly',
  );
  assert.equal(google.searchParams.get('code_challenge_method'), 'S256');
  assert.ok(google.searchParams.get('state'));
  const notebookConsent = await mf.dispatchFetch(auth.href, { redirect: 'manual' });
  assert.equal(notebookConsent.status, 200);
  const notebookHtml = await notebookConsent.text();
  assert.match(notebookHtml, /Allow YouTube \+ Notebook creation/);
  const notebookHandle = notebookHtml.match(/name="handle" value="([^"]+)"/)?.[1];
  const notebookCookie = notebookConsent.headers.get('set-cookie')?.split(';')[0];
  assert.ok(notebookHandle);
  assert.ok(notebookCookie);
  const notebookApproval = await mf.dispatchFetch(base + '/authorize', {
    method: 'POST',
    headers: {
      'content-type': 'application/x-www-form-urlencoded',
      cookie: notebookCookie,
      origin: base,
    },
    body: new URLSearchParams({ handle: notebookHandle, decision: 'approve_notebook' }),
    redirect: 'manual',
  });
  assert.equal(notebookApproval.status, 302);
  const notebookGoogle = new URL(notebookApproval.headers.get('location'));
  assert.equal(notebookGoogle.origin, 'https://accounts.google.com');
  assert.equal(
    notebookGoogle.searchParams.get('scope'),
    'https://www.googleapis.com/auth/youtube.readonly https://www.googleapis.com/auth/notebook',
  );
  console.log(
    'Worker smoke passed: anonymous 401, OAuth discovery, client registration, same-origin form, foreign and null origin rejection, consent cookie, approval and denial.',
  );
} finally {
  await mf.dispose();
}
