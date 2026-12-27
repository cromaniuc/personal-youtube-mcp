import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import { addSources, importNotebooks, type ImportStores } from '../services/notebook-import.ts';
import { READ_ONLY, WRITES } from './annotations.ts';
import type { GoogleSession } from './google-session.ts';
import {
  continuationToken,
  notebookName,
  notebookTitle,
  pageInput,
  sourceVideos,
} from './schemas.ts';

const IMPORT_NOTES =
  'Videos must be public or unlisted and have captions. Videos already present in any accessible notebook are skipped; failed sources do not count as present. SCANNING: call again with continuationToken and the same arguments. SCAN_PAUSED: wait retryAfterSeconds first. Nothing is created until the check completes. DONE lists the result per notebook. Creates persistent resources: do not retry an uncertain write automatically. Sources start as PROCESSING; confirm with get_notebook_sources.';

const importOptions = {
  fullRescan: z
    .boolean()
    .default(false)
    .describe(
      'Ignore the cached index and read every notebook again. Use after adding sources by hand in Notebook.',
    ),
  continuationToken,
};
const notebookRequest = { title: notebookTitle, videos: sourceVideos };
const notebookRequests = z
  .array(z.object(notebookRequest))
  .min(1)
  .max(5)
  .refine(
    (requests) => requests.flatMap(({ videos }) => videos).length <= 20,
    'At most 20 videos in total.',
  );

export function registerNotebookTools(
  server: McpServer,
  session: GoogleSession,
  stores: ImportStores,
): void {
  server.registerTool(
    'create_notebook_with_sources',
    {
      description: `Create one Gemini Notebook (NotebookLM) from 1-10 YouTube videos, when the user asks for it. For several notebooks use create_notebooks. ${IMPORT_NOTES}`,
      inputSchema: { ...notebookRequest, ...importOptions },
      annotations: WRITES,
    },
    async ({ title, videos, ...options }) =>
      session.notebooks((client) => importNotebooks(client, [{ title, videos }], options, stores)),
  );

  server.registerTool(
    'create_notebooks',
    {
      description: `Create 2-5 separate Gemini Notebooks (NotebookLM) with a single duplicate check, up to 20 videos in total. ${IMPORT_NOTES}`,
      inputSchema: { notebooks: notebookRequests, ...importOptions },
      annotations: WRITES,
    },
    async ({ notebooks, ...options }) =>
      session.notebooks((client) => importNotebooks(client, notebooks, options, stores)),
  );

  server.registerTool(
    'add_sources_to_notebook',
    {
      description:
        'Add 1-10 YouTube videos to an existing notebook, or try again a video whose source FAILED. Checks only that notebook for duplicates. The old failed source stays until the user deletes it in Notebook, because the Google API cannot delete. Do not retry an uncertain write automatically.',
      inputSchema: { notebookName, videos: sourceVideos },
      annotations: WRITES,
    },
    async ({ notebookName, videos }) =>
      session.notebooks((client) => addSources(client, notebookName, videos, stores.index)),
  );

  server.registerTool(
    'list_notebooks',
    {
      description:
        'List accessible Gemini Notebooks with resource names, titles and creation dates. Use it to find the notebookName for other tools. Follow nextPageToken.',
      inputSchema: pageInput,
      annotations: READ_ONLY,
    },
    async ({ limit, pageToken }) =>
      session.notebooks((client) => client.listNotebooks(limit, pageToken)),
  );

  server.registerTool(
    'get_notebook_sources',
    {
      description:
        'Check source ingestion states for a notebook. ACTIVE means ready, PROCESSING means pending, FAILED means ingestion failed. Metadata only, no transcript or prompt response.',
      inputSchema: { notebookName, ...pageInput },
      annotations: READ_ONLY,
    },
    async ({ notebookName, limit, pageToken }) =>
      session.notebooks((client) => client.listSources(notebookName, limit, pageToken)),
  );
}
