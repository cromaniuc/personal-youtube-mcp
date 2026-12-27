const EXPIRY_MARGIN_SECONDS = 300;

export type TokenCache = ReturnType<typeof tokenCache>;

/** Access tokens stay in isolate memory only. They are never written to KV or logs. */
export function tokenCache(now: () => number = Date.now) {
  const entries = new Map<string, { accessToken: string; expiresAt: number }>();
  return {
    get(refreshToken: string): string | undefined {
      const entry = entries.get(refreshToken);
      if (entry && entry.expiresAt > now()) return entry.accessToken;
      entries.delete(refreshToken);
      return undefined;
    },
    set(refreshToken: string, accessToken: string, expiresInSeconds = 0): void {
      const usableSeconds = expiresInSeconds - EXPIRY_MARGIN_SECONDS;
      if (usableSeconds <= 0) return;
      entries.set(refreshToken, { accessToken, expiresAt: now() + usableSeconds * 1000 });
    },
    delete(refreshToken: string): void {
      entries.delete(refreshToken);
    },
  };
}
