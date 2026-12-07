# Havyu MCP — public knowledge server

`https://mcp.havyu.org/mcp` · a stateless Cloudflare Worker, deployed separately from the havyu.org site.

It serves what Havyu **knows** (exercise library, weekly volume landmarks, recovery research) and never anything about a user: no user data, no auth, no AI calls. The owning doc is `docs/mcp.md` in the app repo (`havyu-app`).

## Tools

| Tool | Answers |
|---|---|
| `search_exercises` | Library search (aliases included), filter by equipment and muscle; compact records |
| `get_exercise` | One lift in full: pattern, equipment, variants, cue and per-variant cue, volume muscle |
| `get_volume_landmarks` | MEV / MAV / MRV per muscle group |
| `classify_weekly_volume` | Weekly hard sets → under / optimal / high / excess |
| `get_recovery_evidence` | The studies behind the recovery coaching |

All five are read-only. Unknown muscles, equipment and topics come back as errors, never guesses. 60 requests a minute per IP.

## Files

- `src/index.ts`: the server (tools, instructions, rate limit).
- `generated/knowledge.mjs` + `knowledge.meta.json`: **generated, never edit by hand.**
- `wrangler.jsonc`: Worker name `havyu-mcp`, custom domain `mcp.havyu.org`, rate limiter.

## Refreshing the knowledge

After any library, taxonomy, landmark, cardio or research change in the app, run from the app repo:

```
node scripts/export-knowledge.mjs --out ../havyu-web/mcp/generated
```

The export checks the library first and writes nothing if a check fails. Then commit `mcp/generated/` here and push. If `knowledge.meta.json` says `"sourceDirty": true`, commit the app changes first and export again.

## Deploying

Deploys run through **Workers Builds**, like the site, because Wrangler can't be installed on Termux: its `workerd` dependency has no Android build.

One-time setup in the Cloudflare dashboard:

1. **Workers & Pages → Create → Import a repository → `HavyuAI/havyu-web`.**
2. **Project name:** `havyu-mcp` (it must match `name` in `wrangler.jsonc`).
3. **Advanced settings → Root directory:** `mcp`.
4. **Build command:** leave empty. **Deploy command:** `npx wrangler deploy`.
5. **Build watch paths → Include:** `mcp/*`, so edits to the site don't redeploy the MCP.
6. **Save and Deploy.**

`wrangler.jsonc` declares the custom domain, so the first deploy creates `mcp.havyu.org` and its certificate; there's no DNS step. After that, every push to `main` that touches `mcp/` deploys automatically.

## Checking a deploy

- `https://mcp.havyu.org/` redirects to havyu.org. Any path other than `/mcp` returns 404.
- Connect it as a custom connector in Claude (Settings → Connectors) or with the MCP Inspector, then call `get_volume_landmarks`.
- The server version reads `1.0.0+k<schema>.<app commit>`, which shows which app commit the knowledge came from.
