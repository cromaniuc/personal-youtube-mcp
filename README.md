# Personal YouTube and Notebook MCP

A small, single-owner MCP server that connects an AI assistant such as Claude to your YouTube subscriptions and to NotebookLM (Gemini Notebook). It runs on Cloudflare Workers and fits the free plan.

Ask things like:

- "What's new in my subscriptions since last time?"
- "Search my subscriptions for videos about Rust, at least 20 minutes long."
- "Put these three videos in a notebook."
- "Sort the new videos into my topics."

Each person runs their own copy, with their own Google Cloud project and Cloudflare account. It uses only official Google APIs and does not download audio, video or transcripts.

## Tools

| Tool                                                          | What it does                                                                                                                          |
| ------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------- |
| `get_subscription_feed`                                       | New videos from all subscriptions since the last check, or from the last N hours. Hides videos under 10 minutes unless told otherwise |
| `search_subscribed_videos`                                    | Keyword search in titles and descriptions, with period, duration and view filters                                                     |
| `get_my_subscriptions`, `get_channel_details`                 | Subscriptions and channel information                                                                                                 |
| `get_channel_videos`, `get_recent_channel_videos`             | Latest uploads of one channel, or of up to 10                                                                                         |
| `get_video_details`                                           | Duration, description and statistics for up to 50 videos                                                                              |
| `get_my_playlists`, `get_playlist_videos`, `get_liked_videos` | Your playlists and liked videos                                                                                                       |
| `list_notebooks`, `get_notebook_sources`                      | Notebooks, their sources and processing state                                                                                         |
| `create_notebook_with_sources`, `create_notebooks`            | One or several notebooks from YouTube videos, skipping videos you already saved                                                       |
| `add_sources_to_notebook`                                     | Add videos to an existing notebook, or retry a failed one                                                                             |
| `list_topics`, `save_topic`, `delete_topic`                   | Your own topics: which channels belong together, and the rules for their notebooks                                                    |
| `add_videos_to_topic`                                         | Add videos to the current notebook of a topic, creating it when needed                                                                |

## Setup

You need Node.js 24, a Cloudflare account with a workers.dev subdomain, and a Google Cloud project.

### 1. Google Cloud

1. Enable **YouTube Data API v3** and, for notebooks, **Gemini Notebook API** (`notebook.googleapis.com`).
2. Under Google Auth Platform, create an external app and add your account as a test user.
3. Under Data Access, add `https://www.googleapis.com/auth/youtube.readonly` and, for notebooks, `https://www.googleapis.com/auth/notebook`.
4. Create a **Web application** client with the redirect URI `https://<worker>.<subdomain>.workers.dev/callback`.
5. For notebooks, sign in once at https://notebook.google.com/ with the same personal account.

### 2. Cloudflare

The Worker name is `name` in `wrangler.jsonc`. Personal values are stored in Cloudflare, not in Git:

```sh
npm ci
npx wrangler login
npx wrangler secret put MCP_BASE_URL          # https://<worker>.<subdomain>.workers.dev, no trailing slash
npx wrangler secret put ALLOWED_CHANNEL_ID    # your channel ID (UC...), from https://www.youtube.com/account_advanced
npx wrangler secret put GOOGLE_CLIENT_ID
npx wrangler secret put GOOGLE_CLIENT_SECRET
npm run deploy
```

The KV namespace is created on the first deploy and reused afterwards. If Wrangler writes its ID into `wrangler.jsonc`, you don't need to commit it.

### 3. Connect a client

Add `https://<worker>.<subdomain>.workers.dev/mcp` as a custom connector (Streamable HTTP, OAuth). On the consent page, choose **Allow YouTube + Notebook creation** or **Allow YouTube only**, then approve access in Google.

## Development

```sh
npm run format
npm run typecheck
npm test
npm run test:smoke
```

GitHub Actions runs these checks on every push and pull request. To deploy from `main` as well, add a `CLOUDFLARE_API_TOKEN` repository secret ("Edit Cloudflare Workers" template), plus `CLOUDFLARE_ACCOUNT_ID` if the token can reach several accounts. The deploy script keeps your URL and IDs out of the logs.

## Architecture

```
src/
  index.ts     Worker entry point: configuration check and OAuth provider
  config.ts    Environment, grant data and version
  auth/        Consent page, Google OAuth, owner and permission checks
  mcp/         MCP server, tool definitions and the Google session behind them
  services/    Feed, search, duplicate scan and notebook import
  youtube/     YouTube Data API client
  notebooks/   Gemini Notebook API client and YouTube URL parsing
  storage/     Continuation tokens, feed checkpoint and notebook index in KV
  lib/         Small helpers without domain knowledge
```

Tools validate input and call one service or client method. Services hold the rules and receive their clients and stores as arguments, so tests run them without a network. Only the clients know the shape of Google's responses.

## How it works

- **Feed:** each call reads up to 38 upload pages, because Workers Free allows 50 external requests per call. Longer lists continue with a token. The time of the last completed check is kept in KV.
- **Duplicates:** an index in KV records which videos are in which notebook, because Google allows 60 reads per minute per user. New and older entries are refreshed on each import, and matches are confirmed live. A source added by hand can be missed for up to 72 hours; pass `fullRescan` to check everything.
- **Topics:** a topic groups channels and sets a maximum video age, a minimum duration and whether it gets a new notebook every month or keeps one. Topics are data in KV, never in the code. Their notebooks are found by title, such as `Investing 2027-01` or `Investing 2027-01 (2)`, so renaming one detaches it. Channels with mixed subjects belong to no topic; the assistant sorts their videos by title and description.
- **Writes:** nothing is created until the duplicate check completes, and uncertain writes are never retried automatically.

## Security

- OAuth 2.1 with PKCE. Only the YouTube channel in `ALLOWED_CHANNEL_ID` can sign in.
- YouTube access is read-only. Notebook access is a separate choice on the consent page.
- Google tokens are never sent to the MCP client. Access tokens stay in memory; the refresh token is stored encrypted by Cloudflare's OAuth provider library.
- Logs contain error codes and statuses only.

## Limitations

- The Gemini Notebook API is in preview, works with personal accounts, and cannot delete notebooks or sources.
- Videos must be public or unlisted and have a transcript. Very recent uploads can fail and be retried later.
- Watch Later and watch history are not available in the YouTube API.
- While a Google app is in Testing, its refresh tokens can expire after 7 days. Reconnect when that happens.

Not affiliated with Google, YouTube, Anthropic or Cloudflare.

## License

[MIT](LICENSE)
