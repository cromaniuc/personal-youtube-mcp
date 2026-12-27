import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { createServer } from '../src/mcp/server.ts';
import type { Env } from '../src/config.ts';
import { NOTEBOOK_SCOPE, YOUTUBE_SCOPE } from '../src/auth/access.ts';
import { memoryKv } from './helpers/kv.ts';

const owner = 'UC1234567890123456789012',
  channelId = 'UCabcdefghijklmnopqrstuv';
const env = {
  ALLOWED_CHANNEL_ID: owner,
  GOOGLE_CLIENT_ID: 'fake',
  GOOGLE_CLIENT_SECRET: 'fake',
  OAUTH_KV: memoryKv(),
} as Env;

beforeEach(() => {
  env.OAUTH_KV = memoryKv();
});
async function connect(
  props: { channelId: string; googleRefreshToken: string; notebookAuthorized?: boolean },
  fetcher: typeof fetch,
) {
  const server = createServer(env, props, fetcher);
  const client = new Client({ name: 'test', version: '1.0' });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await server.connect(a);
  await client.connect(b);
  return {
    client,
    close: async () => {
      await client.close();
      await server.close();
    },
  };
}

test('MCP advertises and calls channel tools with read-only annotations and bounded input', async () => {
  const calls: string[] = [];
  const fetcher = ((input: RequestInfo | URL) => {
    const u = new URL(String(input));
    calls.push(u.pathname);
    const data =
      u.hostname === 'oauth2.googleapis.com'
        ? { access_token: 'fake', scope: YOUTUBE_SCOPE }
        : u.pathname.endsWith('/channels')
          ? {
              items: [
                {
                  id: channelId,
                  snippet: { title: 'Subscribed' },
                  contentDetails: { relatedPlaylists: { uploads: 'UUabcdefghijklmnopqrstuv' } },
                },
              ],
            }
          : {
              items: [
                {
                  snippet: { title: 'Latest upload' },
                  contentDetails: {
                    videoId: '12345678901',
                    videoPublishedAt: '2026-12-27T09:00:00Z',
                  },
                },
              ],
            };
    return Promise.resolve(
      new Response(JSON.stringify(data), { headers: { 'Content-Type': 'application/json' } }),
    );
  }) as typeof fetch;
  const { client, close } = await connect(
    { channelId: owner, googleRefreshToken: 'fake' },
    fetcher,
  );
  try {
    const listed = await client.listTools();
    assert.equal(listed.tools.length, 15);
    for (const name of ['get_channel_details', 'get_channel_videos', 'get_recent_channel_videos']) {
      const tool = listed.tools.find((t) => t.name === name);
      assert.ok(tool);
      assert.equal(tool.annotations?.readOnlyHint, true);
      assert.equal(tool.annotations?.destructiveHint, false);
    }
    const result = await client.callTool({ name: 'get_channel_videos', arguments: { channelId } });
    assert.equal(result.isError, undefined);
    const content = result.content as { type: string; text: string }[];
    assert.equal(JSON.parse(content[0].text).items[0].title, 'Latest upload');
    assert.equal(calls.length, 3);
    const invalid = await client.callTool({
      name: 'get_channel_videos',
      arguments: { channelId: 'PLarbitrary', limit: 50 },
    });
    assert.equal(invalid.isError, true);
    assert.equal(calls.length, 3);
    const oversize = await client.callTool({
      name: 'get_recent_channel_videos',
      arguments: { channelIds: Array(11).fill(channelId) },
    });
    assert.equal(oversize.isError, true);
    assert.equal(calls.length, 3);
  } finally {
    await close();
  }
});

test('new channel tool still rejects a non-owner grant before contacting Google', async () => {
  const { client, close } = await connect({ channelId, googleRefreshToken: 'fake' }, (() => {
    throw Error('must not fetch');
  }) as typeof fetch);
  try {
    const result = await client.callTool({ name: 'get_channel_videos', arguments: { channelId } });
    assert.equal(result.isError, true);
    assert.match((result.content as { text: string }[])[0].text, /not authorized/);
  } finally {
    await close();
  }
});

const notebookName = 'notebooks/550e8400-e29b-41d4-a716-446655440000';
const sourceName = `${notebookName}/sources/770e8400-e29b-41d4-a716-446655440111`;

test('legacy YouTube grants cannot access Notebook tools even if they advertise them', async () => {
  let calls = 0;
  const { client, close } = await connect({ channelId: owner, googleRefreshToken: 'fake' }, (() => {
    calls++;
    throw Error('must not fetch');
  }) as typeof fetch);
  try {
    const result = await client.callTool({
      name: 'create_notebook_with_sources',
      arguments: { title: 'Research', videos: ['12345678901'] },
    });
    assert.equal(result.isError, true);
    assert.match((result.content as { text: string }[])[0].text, /Reconnect/);
    assert.equal(calls, 0);
  } finally {
    await close();
  }
});

test('notebook creation tool makes exactly the intended POST calls after explicit authorization', async () => {
  const calls: string[] = [];
  const fetcher = ((input: RequestInfo | URL, init?: RequestInit) => {
    const u = new URL(String(input));
    calls.push(u.pathname);
    let data: unknown;
    if (u.hostname === 'oauth2.googleapis.com')
      data = { access_token: 'fake', scope: `${YOUTUBE_SCOPE} ${NOTEBOOK_SCOPE}` };
    else {
      assert.equal(u.origin, 'https://notebook.googleapis.com');
      assert.equal(new Headers(init?.headers).get('Authorization'), 'Bearer fake');
      if (init?.method === 'GET') {
        assert.equal(u.pathname, '/v1/notebooks');
        data = { notebooks: [] };
      } else if (u.pathname === '/v1/notebooks') {
        assert.equal(init?.method, 'POST');
        assert.deepEqual(JSON.parse(String(init?.body)), { display_name: 'Research' });
        data = { name: notebookName, displayName: 'Research' };
      } else {
        assert.equal(u.pathname, `/v1/${notebookName}/sources`);
        assert.deepEqual(JSON.parse(String(init?.body)), {
          web_content: { url: 'https://www.youtube.com/watch?v=12345678901' },
        });
        data = { name: sourceName, state: 'PROCESSING' };
      }
    }
    return Promise.resolve(
      new Response(JSON.stringify(data), { headers: { 'Content-Type': 'application/json' } }),
    );
  }) as typeof fetch;
  const { client, close } = await connect(
    { channelId: owner, googleRefreshToken: 'fake', notebookAuthorized: true },
    fetcher,
  );
  try {
    const listed = await client.listTools();
    const tool = listed.tools.find((t) => t.name === 'create_notebook_with_sources');
    assert.equal(tool?.annotations?.readOnlyHint, false);
    assert.equal(tool?.annotations?.idempotentHint, false);
    assert.equal(
      listed.tools.find((t) => t.name === 'get_notebook_sources')?.annotations?.readOnlyHint,
      true,
    );
    const bad = await client.callTool({
      name: 'create_notebook_with_sources',
      arguments: { title: 'Research', videos: ['https://attacker.example/watch?v=12345678901'] },
    });
    assert.equal(bad.isError, true);
    assert.equal(calls.length, 0);
    const result = await client.callTool({
      name: 'create_notebook_with_sources',
      arguments: { title: 'Research', videos: ['12345678901', 'https://youtu.be/12345678901?t=9'] },
    });
    assert.equal(result.isError, undefined);
    const data = JSON.parse((result.content as { text: string }[])[0].text);
    assert.equal(data.status, 'DONE');
    const made = data.notebooks[0];
    assert.equal(made.notebookName, notebookName);
    assert.equal(made.sourceRequestsAccepted, 1);
    assert.equal(made.sources[0].source.state, 'PROCESSING');
    assert.equal(calls.length, 4);
  } finally {
    await close();
  }
});

test('unexpected Google scopes prevent notebook creation and YouTube writes', async () => {
  let calls = 0;
  const { client, close } = await connect(
    { channelId: owner, googleRefreshToken: 'fake', notebookAuthorized: true },
    (() => {
      calls++;
      return Promise.resolve(
        new Response(
          JSON.stringify({
            access_token: 'fake',
            scope: `${YOUTUBE_SCOPE} ${NOTEBOOK_SCOPE} https://www.googleapis.com/auth/youtube`,
          }),
          { headers: { 'Content-Type': 'application/json' } },
        ),
      );
    }) as typeof fetch,
  );
  try {
    const result = await client.callTool({
      name: 'create_notebook_with_sources',
      arguments: { title: 'Research', videos: ['12345678901'] },
    });
    assert.equal(result.isError, true);
    assert.equal(calls, 1);
  } finally {
    await close();
  }
});

test('MCP never creates an empty notebook when all requested sources already exist', async () => {
  let writes = 0;
  const { client, close } = await connect(
    { channelId: owner, googleRefreshToken: 'fake', notebookAuthorized: true },
    ((input: RequestInfo | URL, init?: RequestInit) => {
      const u = new URL(String(input));
      let data: unknown;
      if (u.hostname === 'oauth2.googleapis.com')
        data = { access_token: 'fake', scope: `${YOUTUBE_SCOPE} ${NOTEBOOK_SCOPE}` };
      else {
        if (init?.method === 'POST') writes++;
        data =
          u.pathname === '/v1/notebooks'
            ? { notebooks: [{ name: notebookName, displayName: 'Existing' }] }
            : {
                sources: [
                  {
                    name: sourceName,
                    originalUrl: 'https://youtu.be/12345678901?t=25',
                    state: 'PROCESSING',
                  },
                ],
              };
      }
      return Promise.resolve(
        new Response(JSON.stringify(data), { headers: { 'Content-Type': 'application/json' } }),
      );
    }) as typeof fetch,
  );
  try {
    const result = await client.callTool({
      name: 'create_notebook_with_sources',
      arguments: { title: 'New', videos: ['12345678901'] },
    });
    const data = JSON.parse((result.content as { text: string }[])[0].text);
    assert.equal(data.notebooks[0].status, 'ALL_ALREADY_INCLUDED');
    assert.equal(data.notebooks[0].skippedDuplicates[0].notebookTitle, 'Existing');
    assert.equal(writes, 0);
  } finally {
    await close();
  }
});

test('the feed saves its checkpoint through MCP and the next call continues from it', async () => {
  const published = new Date(Date.now() - 3 * 3600000).toISOString();
  const { client, close } = await connect({ channelId: owner, googleRefreshToken: 'fake' }, ((
    input: RequestInfo | URL,
  ) => {
    const u = new URL(String(input));
    const data =
      u.hostname === 'oauth2.googleapis.com'
        ? { access_token: 'fake', scope: YOUTUBE_SCOPE }
        : u.pathname.endsWith('/subscriptions')
          ? { items: [{ snippet: { resourceId: { channelId } } }] }
          : u.pathname.endsWith('/channels')
            ? {
                items: [
                  {
                    id: channelId,
                    contentDetails: { relatedPlaylists: { uploads: 'UUabcdefghijklmnopqrstuv' } },
                  },
                ],
              }
            : u.pathname.endsWith('/playlistItems')
              ? {
                  items: [
                    {
                      snippet: { title: 'New' },
                      contentDetails: { videoId: '12345678901', videoPublishedAt: published },
                    },
                  ],
                }
              : { items: [{ id: '12345678901', contentDetails: { duration: 'PT20M' } }] };
    return Promise.resolve(Response.json(data));
  }) as typeof fetch);
  const feed = async (args = {}) =>
    JSON.parse(
      (
        (await client.callTool({ name: 'get_subscription_feed', arguments: args })).content as {
          text: string;
        }[]
      )[0].text,
    );
  try {
    const first = await feed();
    assert.equal(first.items.length, 1);
    assert.equal(first.checkpointSaved, true);
    assert.equal(first.minDurationSeconds, 600);
    const second = await feed();
    assert.equal(second.items.length, 0);
    assert.equal(second.previousCheck, first.coverage.to);
    assert.equal((await feed({ hours: 10 })).items.length, 1);
  } finally {
    await close();
  }
});
