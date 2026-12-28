/** In-memory KV namespace with the operations the server uses. */
export function memoryKv(): KVNamespace {
  const values = new Map<string, string>();
  return {
    put: async (key: string, value: string) => void values.set(key, value),
    get: async (key: string) => (values.has(key) ? JSON.parse(values.get(key)!) : null),
    list: async ({ prefix }: { prefix: string }) => ({
      keys: [...values.keys()].filter((name) => name.startsWith(prefix)).map((name) => ({ name })),
    }),
    delete: async (key: string) => void values.delete(key),
  } as unknown as KVNamespace;
}
