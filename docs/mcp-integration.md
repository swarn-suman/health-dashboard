# MCP integration (production)

Independent MCP service on `https://mcp.YOURDOMAIN.com`.

## Transport and auth

- Transport: Streamable HTTP (`POST/GET /mcp`)
- OAuth 2.1 authorization-code + PKCE
- Discovery:
  - `/.well-known/oauth-authorization-server`
  - `/.well-known/oauth-protected-resource`
  - `/.well-known/oauth-protected-resource/mcp`
- Resource audience: `MCP_RESOURCE_URL` (example `https://mcp.YOURDOMAIN.com/mcp`)
- Scopes: `health.read`, `reports.read`, `reports.create`
- Short-lived access tokens (`MCP_ACCESS_TOKEN_TTL_SECONDS`, default 900)
- Revocation: `POST /oauth/revoke`
- Patient id is **bound in the token** after caregiver consent — tools ignore client-supplied patient ids

Google OAuth tokens are never accepted as MCP tokens.

## Compatible client connection

1. Point the MCP client at `https://mcp.YOURDOMAIN.com/mcp`.
2. On `401`, read `WWW-Authenticate` / protected resource metadata for the issuer.
3. Register (or use dynamic registration at `/oauth/register`).
4. Run authorization-code + PKCE against `/oauth/authorize` and `/oauth/token`.
5. Call tools with `Authorization: Bearer <access_token>`.

Interactive caregiver consent must attach `patient_id` before token issuance. The bootstrap authorize handler refuses tokens without patient binding (`patient_binding_required`).

## Tools

| Tool | Scope |
| --- | --- |
| get_health_summary | health.read |
| get_metric_history | health.read |
| analyze_trends | health.read |
| analyze_sleep | health.read |
| analyze_recovery | health.read |
| analyze_correlations | health.read |
| compare_periods | health.read |
| get_data_quality | health.read |
| generate_health_report | reports.create |
| get_report | reports.read |

## Local smoke test

```bash
# after local compose is up
curl -fsS http://127.0.0.1:8001/health
curl -fsS http://127.0.0.1:8001/.well-known/oauth-protected-resource/mcp
```

Issue a test JWT only in development using `MCP_TOKEN_SIGNING_KEY`, with `aud`/`iss`/`patient_id`/`scope` set, then:

```bash
curl -s http://127.0.0.1:8001/mcp \
  -H "Authorization: Bearer $TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"jsonrpc":"2.0","id":1,"method":"tools/list"}'
```

## SDK note

`mcp` Python package is installed in the MCP image. An optional FastMCP mount is attempted at `/sdk-mcp`. The primary production path is the OAuth-protected `/mcp` JSON-RPC surface documented above, verified against current Streamable HTTP practices.
