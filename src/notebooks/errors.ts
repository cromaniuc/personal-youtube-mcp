import { AppError } from '../lib/errors.ts';

export class NotebookError extends AppError {
  declare readonly status: number;
}

type Method = 'GET' | 'POST';

/** A failed write may still have happened, so its message never suggests a plain retry. */
export function networkError(method: Method): NotebookError {
  return new NotebookError(
    method === 'POST'
      ? 'Notebook request outcome is unknown. Check your notebooks or sources before retrying.'
      : 'Notebook service is temporarily unavailable.',
    'network_error',
    503,
  );
}

export function invalidResponseError(method: Method): NotebookError {
  return new NotebookError(
    method === 'POST'
      ? 'Notebook request outcome is unknown. Check Notebook before retrying.'
      : 'Notebook returned an invalid response.',
    'notebook_invalid_response',
    502,
  );
}

export function httpError(method: Method, status: number): NotebookError {
  if (status >= 500) {
    return new NotebookError(
      method === 'POST'
        ? 'Notebook request outcome is unknown. Check Notebook before retrying.'
        : 'Notebook service is temporarily unavailable.',
      'notebook_unavailable',
      status,
    );
  }
  switch (status) {
    case 401:
      return new NotebookError(
        'Notebook authorization expired. Reconnect Claude.',
        'notebook_unauthorized',
        status,
      );
    case 403:
      return new NotebookError(
        'Notebook access denied. Enable the Gemini Notebook API in your Google Cloud project, use a personal Google Account that has signed in to Notebook, and reconnect with Notebook consent.',
        'notebook_forbidden',
        status,
      );
    case 404:
      return new NotebookError(
        'Notebook or source not found or inaccessible.',
        'notebook_not_found',
        status,
      );
    case 429:
      return new NotebookError(
        'Notebook rate or account quota exceeded. Check your free plan limits before retrying.',
        'notebook_quota',
        status,
      );
    default:
      return new NotebookError(
        `Notebook API rejected the request (HTTP ${status}).`,
        'notebook_api_error',
        status,
      );
  }
}
