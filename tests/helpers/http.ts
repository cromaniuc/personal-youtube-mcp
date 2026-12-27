type Handler = (url: URL, init?: RequestInit) => Response | Promise<Response>;

/** A fetch replacement that answers from the handler. Nothing reaches the network. */
export function mockFetch(handler: Handler): typeof fetch {
  return (async (input: RequestInfo | URL, init?: RequestInit) =>
    handler(new URL(String(input)), init)) as typeof fetch;
}

export const json = (data: unknown, status = 200) => Response.json(data, { status });
