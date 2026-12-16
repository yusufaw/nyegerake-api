# Connect Nyegerake to ChatGPT and Claude

The application exposes an optional OAuth-protected MCP endpoint at `/mcp`.
It supports `list_language_pairs`, `search_entries`, and `add_entry`, sharing
the same phrase service and MongoDB collection as the admin website and bot.

## What you need

- Node.js 20+ and the existing application/MongoDB setup.
- The existing public HTTPS deployment at `https://lingo.yusufaw.me/mcp`. Use standard
  port 443 for Claude's remote connectors.
- An OAuth/OIDC identity provider configured for authorization code flow with
  PKCE S256, owner login/consent, and signed JWT API access tokens.
- Permission to add custom MCP connections in each LLM account/workspace.

The app is the OAuth **resource server**. Your identity provider hosts login,
consent, code exchange, refresh-token rotation, client registration and grant
revocation. Admin website credentials/cookies do not authenticate MCP requests.
No LLM API key or new phrase schema is required.

## Configure the OAuth provider

This deployment uses the Auth0 tenant `dev-bymr28jfhefweg0s.eu.auth0.com`.
Its public discovery document confirms authorization code flow with PKCE S256:

```text
https://dev-bymr28jfhefweg0s.eu.auth0.com/.well-known/openid-configuration
```

Discovery is verified; API permissions, owner identity and client registrations
still need to be configured in the Auth0 dashboard. Another standards-compatible
provider can use the same contract. In your provider dashboard:

1. Create an API/resource with identifier exactly your final MCP URL, including
   `/mcp` and without a trailing slash. For this deployment, use
   `https://lingo.yusufaw.me/mcp`.
2. Define `phrases:read` and `phrases:write`. Reading and tool discovery require
   read permission; adding an entry requires both permissions.
3. Configure RS256 or ES256 signed **access tokens**, with a lifetime of at most
   900 seconds. Tokens must contain `iss`, `sub`, `aud`, `iat`, `exp`, and a
   space-separated `scope` string. Set `aud` to the API identifier from step 1;
   the usual OIDC ID token with an OAuth client ID as audience will be rejected.
4. Enable authorization code flow with PKCE S256 and explicit consent. If using
   refresh tokens, enable rotation/reuse detection and revoke the entire grant
   when disconnecting a client. Keep client access restricted to the owner.
5. Ensure RFC 8707 `resource` requests map to this API's audience. For Auth0,
   enable **Resource Parameter Compatibility Profile** in the tenant's advanced
   settings. See [Auth0's resource/audience guidance](https://support.auth0.com/center/s/article/mcp-audience-error-with-auth0).
6. Register separate OAuth clients for ChatGPT and Claude, using the exact callback
   URL each platform displays. Avoid redirect-URI wildcards. Enter each client's
   credentials in that platform's custom connector settings when supported.
   If that platform requires automatic registration instead, enable a compatible
   CIMD or dynamic registration flow in your provider. Token-endpoint client auth
   methods must agree with the client configuration.
7. Find your owner's stable user ID (`sub`) in the provider's user dashboard.
   The server checks this subject in addition to the token signature, issuer,
   audience, expiry and scopes. Other accounts cannot access the libraries.

The provider's discovery document must advertise `authorization_endpoint`,
`token_endpoint`, `jwks_uri`, `response_types_supported` including `code`, and
`code_challenge_methods_supported` including `S256`. All configured endpoints
must use HTTPS in production. Copy the issuer exactly as the discovery document
reports it, including its choice of trailing slash.

OAuth credentials belong in the provider and the clients. This application needs
only public discovery information and the owner's subject; it does not need a
client secret or an issuer signing key.

## Configure the application

Install dependencies with `npm ci`, then add these values to the deployment's
environment (replace the examples with your own):

```dotenv
MCP_ENABLED=true
MCP_PUBLIC_URL="https://lingo.yusufaw.me/mcp"
MCP_OAUTH_ISSUER="https://dev-bymr28jfhefweg0s.eu.auth0.com/"
MCP_OWNER_SUBJECT="YOUR-OWNER-USER-ID"
NODE_ENV=production
```

Optional settings:

| Setting | Purpose |
| --- | --- |
| `MCP_OAUTH_METADATA_URL` | Override discovery URL; defaults to issuer + `/.well-known/openid-configuration`. Useful for providers using RFC 8414 metadata instead. |
| `MCP_ALLOWED_ORIGINS` | Comma-separated exact browser origins in addition to the MCP server's own origin. Leave blank for server-to-server clients without an Origin header. |

MCP defaults to disabled. An enabled configuration missing a URL, issuer or owner
subject fails startup. Startup also fetches provider metadata with a five-second
timeout and rejects an unexpected issuer or a provider without advertised PKCE
S256 support. Existing admin credentials remain configured separately.

HTTP is accepted only on loopback addresses outside production, for local tests.
Never set `MCP_DANGEROUSLY_ALLOW_INSECURE_ISSUER_URL` in production.

## Deploy and check discovery

Use the existing single application process. Configure the reverse proxy to:

- Preserve the public Host header and the Authorization header.
- Route `/mcp`, `/.well-known/oauth-protected-resource/mcp`, and
  `/.well-known/oauth-authorization-server` to the Node app.
- Support streaming HTTP responses, avoid response buffering/caching for MCP,
  and allow enough time for a database operation to finish.
- Terminate valid public HTTPS on port 443. Set `TRUST_PROXY=1` only under the
  existing documented one-trusted-proxy arrangement.

Restart the app. It should log `MCP enabled at /mcp`. Verify:

```sh
curl -i https://lingo.yusufaw.me/.well-known/oauth-protected-resource/mcp
curl -i https://lingo.yusufaw.me/.well-known/oauth-authorization-server
curl -i https://lingo.yusufaw.me/mcp
```

The first two return public discovery JSON. The unauthenticated MCP request
returns 401 with a `WWW-Authenticate` header containing `resource_metadata` and
the required read scope. Browser-origin checks allow only configured origins;
non-browser clients without an Origin header are accepted. Authenticated requests
are limited to 16 KiB, and the endpoint allows 120 requests per IP per minute.

## Connect ChatGPT

Follow the current [custom MCP setup guide](https://developers.openai.com/api/docs/guides/custom-mcp-server).
In ChatGPT on the web, add a custom MCP server named **Nyegerake**, enter the
exact `/mcp` URL, choose OAuth, and enter the pre-registered client credentials
if applicable. Complete owner sign-in and consent. Install/enable the resulting
connection in the conversation; workspace policies may control availability.

See also [OpenAI's OAuth contract](https://developers.openai.com/plugins/build/auth)
for callback URLs, client registration choices and resource indicators.

## Connect Claude

Follow the current [remote connector setup guide](https://support.claude.com/en/articles/11175166-get-started-with-custom-connectors-using-remote-mcp).
Add a custom connector named **Nyegerake** with the same exact `/mcp` URL.
Configure your pre-registered OAuth client in the connector's advanced settings
when available, then sign in as the owner and approve the scopes. Organization
admins may need to add the connector before members can connect it.

Remote Claude connections originate from Anthropic's servers, including when
using Claude Desktop. A localhost URL or a URL reachable only on your own network
is insufficient for this connection method.

## End-to-end smoke test

Run these steps separately in ChatGPT and Claude:

1. Ask: “Use Nyegerake to list my language libraries.” Expect all four pairs.
2. Ask: “Search my Dutch → English library for Goedemorgen.” Verify results.
3. Ask: “Add ‘MCP verbindingstest ChatGPT’ meaning ‘MCP connection test ChatGPT’
   to my Dutch → English library.” Substitute Claude in both fields for its test.
4. Review any client save confirmation, then verify the returned entry ID and
   the same entry in `/admin?pair=nl-en`.
5. Repeat the identical add request. Expect a duplicate error and a single row.
6. Remove the test entries through the existing admin website when finished.

These are real writes: run them against a development deployment first.
Client-side action confirmations follow the platform's permission settings;
the server independently enforces owner access and write scope on every call.

## Troubleshooting and revocation

| Symptom | Check |
| --- | --- |
| Startup discovery failure | Issuer spelling/trailing slash, discovery URL, HTTPS, provider reachability and PKCE metadata. |
| Cannot connect | Public port 443, proxy routing, exact `/mcp` URL, OAuth client callback registration and resource indicator support. |
| 401 after sign-in | API access token rather than ID token, owner `sub`, exact issuer/audience, signing key, `iat`/`exp`, lifetime no greater than 15 minutes. |
| 403 / insufficient scope | Consent includes `phrases:read`; add also needs `phrases:write`. Reconnect if the client does not handle scope step-up. |
| 403 host/origin | Preserve the public Host through the proxy. Allow an exact trusted browser origin only if your client sends it. |
| 429 | Wait for the per-IP minute window; review trusted proxy settings. |
| Duplicate or ambiguous timeout | Search first. A timed-out save may have completed; retries never overwrite existing entries. |

Revoke the client grant/refresh tokens in the identity provider, and remove the
connection from ChatGPT/Claude. Because access JWTs are verified locally, an
already issued token may continue to work until expiry, at most 15 minutes after
issuance. Admin logout/password changes do not revoke OAuth grants. For immediate
server-wide cutoff, set `MCP_ENABLED=false` and restart. Saved entries remain.

JWKS signing keys are fetched on demand and cached for up to five minutes.
Provider/JWKS failures fail closed; the app never bypasses verification.

## Verification status

`npm test` exercises both the current SDK client and legacy Streamable HTTP
requests over real local HTTP, with a temporary MongoDB and local JWT issuer.
Coverage includes discovery, owner/audience/signature/expiry checks, scopes,
validation, concurrent duplicates, legacy records, pagination, body limits,
host/origin protection and rate limiting.

Search results include only entry ID, pair, phrase, meaning and creation timestamp.
Legacy records without a timestamp return `createdAt: null`.

The local test issuer serves discovery and signing keys; it does not implement
interactive OAuth. PKCE exchange, consent, redirect validation, refresh rotation,
revocation and hosted ChatGPT/Claude compatibility must be checked against your
chosen provider using the real connection smoke test above. No production
credentials or deployment configuration are changed by the tests.
