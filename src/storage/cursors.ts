import { AppError } from '../lib/errors.ts';

const TTL_SECONDS = 900;

export class CursorError extends AppError {
  constructor(message: string) {
    super(message, 'cursor');
  }
}

export type CursorKind = 'search' | 'feed' | 'import';
export type CursorStore = ReturnType<typeof cursorStore>;

/** Single-use continuation tokens for work that does not fit in one request. */
export function cursorStore(kv: KVNamespace, owner: string) {
  const keyOf = (kind: CursorKind, token: string) =>
    `personal-mcp:cursor:${kind}:${owner}:${token}`;
  return {
    async save<T>(kind: CursorKind, state: T): Promise<string> {
      const token = crypto.randomUUID();
      await kv.put(keyOf(kind, token), JSON.stringify(state), { expirationTtl: TTL_SECONDS });
      return token;
    },
    async take<T>(kind: CursorKind, token: string): Promise<T> {
      if (!/^[a-f0-9-]{36}$/i.test(token)) {
        throw new CursorError('Invalid continuation token. Start the operation again.');
      }
      const key = keyOf(kind, token);
      const state = await kv.get<T>(key, 'json');
      if (!state) {
        throw new CursorError(
          'Continuation expired or was already consumed. Start the operation again. No unverified import will be made.',
        );
      }
      await kv.delete(key);
      return state;
    },
  };
}
