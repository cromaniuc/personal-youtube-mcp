import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  AuthError,
  NOTEBOOK_SCOPE,
  YOUTUBE_SCOPE,
  requireGoogleScopes,
  requireOwner,
} from '../src/auth/access.ts';
import { exchangeGoogleToken } from '../src/auth/google-oauth.ts';
import { json, mockFetch } from './helpers/http.ts';

const owner = 'UC1234567890123456789012';

test('requires only read-only Google scope', () => {
  requireGoogleScopes(YOUTUBE_SCOPE, false);
  assert.throws(
    () => requireGoogleScopes(YOUTUBE_SCOPE + ' https://www.googleapis.com/auth/youtube', false),
    AuthError,
  );
  assert.throws(() => requireGoogleScopes(undefined, false), AuthError);
});
test('rejects channel mismatch', () => {
  requireOwner(owner, owner);
  assert.throws(() => requireOwner('other', owner), /not authorized/);
});
test('refresh token is sent only to Google token endpoint', async () => {
  const result = await exchangeGoogleToken(
    { GOOGLE_CLIENT_ID: 'fake-id', GOOGLE_CLIENT_SECRET: 'fake-secret' },
    { grant_type: 'refresh_token', refresh_token: 'fake-refresh' },
    mockFetch((u, init) => {
      assert.equal(u.origin, 'https://oauth2.googleapis.com');
      assert.equal(init?.method, 'POST');
      assert.equal(
        new URLSearchParams(init?.body as URLSearchParams).get('refresh_token'),
        'fake-refresh',
      );
      return json({ access_token: 'fake-token' });
    }),
  );
  assert.equal(result.access_token, 'fake-token');
});
test('expired credentials return a reconnect error, no raw token content', async () => {
  await assert.rejects(
    () =>
      exchangeGoogleToken(
        { GOOGLE_CLIENT_ID: 'fake-id', GOOGLE_CLIENT_SECRET: 'fake-secret' },
        { grant_type: 'refresh_token', refresh_token: 'fake-token' },
        mockFetch(() => json({ error: 'invalid_grant', error_description: 'sensitive' }, 400)),
      ),
    (e: unknown) =>
      e instanceof AuthError && e.reason === 'invalid_grant' && !e.message.includes('sensitive'),
  );
});

test('Notebook requires precisely the two approved scopes; no YouTube write scope is accepted', () => {
  requireGoogleScopes(`${YOUTUBE_SCOPE} ${NOTEBOOK_SCOPE}`, true);
  assert.throws(() => requireGoogleScopes(YOUTUBE_SCOPE, true), AuthError);
  assert.throws(() => requireGoogleScopes(`${YOUTUBE_SCOPE} ${NOTEBOOK_SCOPE}`, false), AuthError);
  assert.throws(
    () =>
      requireGoogleScopes(
        `${YOUTUBE_SCOPE} ${NOTEBOOK_SCOPE} https://www.googleapis.com/auth/youtube`,
        true,
      ),
    AuthError,
  );
});
