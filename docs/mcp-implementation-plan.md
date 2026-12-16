# MCP implementation plan

## Implementation status

The resource server, three tools, configuration, documentation and local HTTP/
MongoDB integration tests are implemented. See [MCP setup](mcp-setup.md).

Authentication uses the external-provider option below. The current SDK v2
recommends a dedicated identity provider and freezes its former authorization
server helpers, so this app verifies owner tokens rather than hosting login,
consent or refresh-token state. Provider-side configuration and live connection
tests in ChatGPT/Claude remain deployment steps; they have not been verified by
the local integration tests.

## Goal

Allow the owner to search and add phrase entries from ChatGPT and Claude using
one authenticated remote MCP server hosted by the existing Express application.

Example request:

> Add “Goedemorgen” meaning “Good morning” to my Dutch → English library.

The client selects the tool, obtains any required user confirmation, and calls
the server. The server validates and saves the entry through the existing phrase
service. A successful tool response includes the saved entry ID and language pair.

## First release

- Single owner, matching the current admin model.
- The existing four language pairs: `en-id`, `nl-en`, `de-en`, and `nl-de`.
- Three tools: `list_language_pairs`, `search_entries`, and `add_entry`.
- Remote Streamable HTTP at `/mcp`, served through HTTPS in production.
- OAuth authorization with separate read and write scopes.
- Existing admin, public API, bot, and phrase compatibility behavior preserved.

Bulk imports, editing, deletion, multi-user libraries, local stdio transport,
and custom chat interfaces are outside the first release. No LLM API key is
required by this service.

## Architecture

```text
ChatGPT / Claude
      |
      | HTTPS + OAuth access token
      v
Express /mcp
      |
      | validated tool arguments + scope enforcement
      v
SentencesService + lib/phrases
      |
      v
MongoDB
```

Use the official MCP TypeScript/JavaScript SDK and its schema validation support.
Check the maintained SDK version, Node.js compatibility, CommonJS integration,
and Express transport API before selecting and pinning dependencies.

Prefer a stateless MCP transport for these independent request/response tools.
Create and dispose SDK server/transport instances according to the SDK's supported
lifecycle; do not share mutable per-connection state between users or requests.
Do not introduce a second process that would also launch Telegram polling.

## Tool contracts

| Tool | Arguments | Result | Required scope |
| --- | --- | --- | --- |
| `list_language_pairs` | Empty object | Pair IDs, names, source and target language codes | `phrases:read` |
| `search_entries` | Required `pair`; optional `query` and `page` | Entries, total, current page, page count | `phrases:read` |
| `add_entry` | Required `pair`, `phrase`, and `meaning` | Saved entry ID, pair, phrase, meaning, creation timestamp | `phrases:write` |

- Require an explicit pair enum; do not silently default writes to English.
- Enforce trimmed, nonempty phrase and meaning values of at most 500 characters.
- Limit search text to 100 characters and page to an integer from 1 to 100000.
- Reuse the current 20-entry search pagination.
- Return stable, explicit output fields rather than spreading raw MongoDB records.
- Provide structured results and a readable text fallback.
- Mark discovery/search tools as read-only and the add tool as a write action.
- Describe when to use each tool, the supported pairs, and duplicate behavior.
- Instruct clients to ask when the pair or translation is unclear and to report
  success only after receiving a successful save response. Server validation and
  authorization remain authoritative regardless of client behavior.

Use `PAIRS`, `listSentences`, and `addNewSentence` as the implementation sources.
Preserve legacy English → Indonesian writes and normalized duplicate detection.

## Authentication and authorization

Use a dedicated OAuth identity provider and the maintained `jose` library for
JWT verification. The selected architecture uses an external provider, with
Auth0 setup documented as an option. The provider authenticates the owner and
hosts consent, PKCE, client registration, refresh rotation and grant revocation.
The app pins the issuer, resource audience and owner subject, verifies signatures
and expiry, and enforces tool scopes. Existing admin login stays separate.

The following requirements describe the complete OAuth system. Provider-owned
requirements must be verified during deployment; they are not app features or
claims made by the local signing-key/discovery fixture.

Authentication design requirements:

1. Publish OAuth protected-resource metadata and authorization-server discovery
   metadata, with the correct externally visible HTTPS URLs.
2. Support authorization code flow with PKCE (`S256`) and the client registration
   mechanism verified to work with both target clients. Start with pre-registered
   ChatGPT and Claude clients where supported; add CIMD or dynamic registration
   only if needed for the validated connection flow.
3. Authenticate only the configured owner and show explicit consent identifying
   the client and requested `phrases:read` / `phrases:write` permissions.
4. Reuse password verification and login rate limiting. Keep OAuth browser-session
   handling separate from `/mcp` bearer-token handling. Current admin cookies are
   scoped to `/admin`, so an OAuth consent route needs deliberate session routing
   and CSRF protection; it cannot implicitly rely on those cookies.
5. Validate exact registered redirect URIs, one-time authorization codes, PKCE,
   token issuer, intended MCP resource/audience, expiration, and required scope.
6. Persist authorization grants and refresh-token state in MongoDB as needed by
   the selected library, with expiry indexes and safe secret storage. Support
   short-lived access tokens, refresh rotation, and revocation; document the
   maximum remaining access-token validity after revocation.
7. Provide an owner-accessible way to revoke a connection. Document how credential
   changes affect existing OAuth grants rather than assuming admin logout revokes
   MCP access.
8. Reject unauthorized requests before phrase service calls. Use proper 401/403
   responses and discovery challenges. Never accept admin session cookies as MCP
   authorization or expose password/token values in tool results or logs.

Host/origin checks, request size limits, rate limits, and proxy configuration
must cover the new endpoint. Validate origins when present while allowing
legitimate server-to-server clients without an Origin header.

## Error and retry behavior

- Map validation and duplicate errors to clear MCP tool errors with stable codes.
- Handle both service-level duplicate checks and MongoDB unique-index conflicts.
- Repeated add calls must never silently overwrite an entry. Return a duplicate
  error; do not claim a repeated call is a newly successful save.
- After a timeout, clients should search before retrying because the save may
  already have completed. Exact retry replay is not promised in this release.
- Return generic internal-error messages for unexpected failures. Log only the
  diagnostic information needed to investigate, excluding credentials and tokens.

## Implementation sequence

1. **Confirm protocol and auth compatibility.** Validate a small authenticated
   Streamable HTTP server with the selected SDK/auth library in both clients.
   Record registration method, callback URLs, metadata behavior, and runtime
   requirements. This is the first milestone because it resolves the main risk.
2. **Add configuration and transport.** Add validated MCP settings, disabled by
   default, and mount `/mcp` before the application's final 404/error handlers.
   Reject partial or unsafe enabled configurations during startup. Keep external
   origin/issuer settings explicit instead of trusting arbitrary request headers.
3. **Implement owner authorization.** Add discovery, login/consent integration,
   token verification, scope enforcement, persistence, and connection revocation.
4. **Implement tools.** Register schemas and annotations, reuse the phrase service,
   serialize results, and map expected errors.
5. **Verify automatically.** Add protocol and auth integration tests against an
   isolated temporary database and run the existing regression suite.
6. **Document and deploy.** Add environment examples and client setup instructions,
   then smoke-test the deployed HTTPS endpoint from both platforms using a
   dedicated test phrase and verify it appears in the web admin.

## Expected file changes

| File or area | Change |
| --- | --- |
| `package.json`, lockfile | SDK, schema, and selected OAuth dependencies |
| `lib/config.js` | Validated MCP enablement, public URL, issuer and auth settings |
| `lib/mcp.js` | MCP factory, tool schemas, handlers and result/error mapping |
| `routes/mcp.js` | HTTP transport, bearer authorization, request limits |
| `lib/mcpAuth.js` | Provider discovery, JWKS loading and owner access-token verification |
| `app.js`, `index.js` | Dependency injection, route wiring and lifecycle cleanup |
| `test/mcp.test.js` | Protocol, tool and authorization integration coverage |
| `example.env`, `README.md`, `docs/mcp-setup.md` | Configuration and connection guide |

OAuth grants and refresh tokens live in the provider, so no OAuth MongoDB
collections are added. Keep business rules in the current phrase service rather
than duplicating them in MCP handlers.

## Verification and acceptance criteria

- MCP initialization, tool discovery and tool invocation work over real HTTP
  through an SDK client, including correct cleanup on failed requests.
- Unauthenticated/expired/wrong-audience tokens cannot read or write entries;
  read-only grants cannot add entries.
- OAuth checks cover invalid redirect URIs, PKCE failure, replayed codes, denied
  consent, expired grants, refresh rotation and connection revocation.
- Valid add calls work for all four pairs; invalid pairs, blank/oversized fields,
  normalized duplicates and concurrent duplicate writes behave correctly.
- Search respects pair boundaries, pagination and legacy records.
- Disabled MCP and invalid configuration behave as documented.
- Existing tests pass using the isolated MongoDB helper; browser checks run when
  shared admin login/session behavior changes.
- From both ChatGPT and Claude, the owner can connect, find the three tools,
  search, save a test phrase, and see the same entry in the admin website.
- Document any client-specific account/workspace access requirements discovered
  during the real connection test. Automated protocol tests alone do not prove
  that either hosted client can connect successfully.

## Deployment and rollback

Serve `/mcp` and OAuth discovery/authorization routes through the existing HTTPS
reverse proxy. Verify that it forwards authorization headers and supports the
selected transport's response streaming and timeouts. Keep the app's existing
single-process deployment model.

Enable MCP only after OAuth settings and the public URL are configured. Record
new MongoDB collections/indexes and any issuer signing-key storage requirements;
phrase data requires no schema migration for these tools.

Rollback by disabling MCP and restarting the application, then revoking grants
if retiring the integration. Previously saved phrases remain ordinary entries.

## References

- [MCP authorization specification](https://modelcontextprotocol.io/specification/latest/basic/authorization)
- [ChatGPT custom MCP server guide](https://developers.openai.com/api/docs/guides/custom-mcp-server)
- [Claude remote connector setup](https://support.claude.com/en/articles/11175166-get-started-with-custom-connectors-using-remote-mcp)

Client setup and SDK APIs should be rechecked against current official docs during
implementation; the exact UI labels and supported registration options can change.
