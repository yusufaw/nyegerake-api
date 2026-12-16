'use strict';
const { OAuthError, OAuthErrorCode } = require('@modelcontextprotocol/server');
const { mcpUrl } = require('./config');
const SCOPES = ['phrases:read', 'phrases:write'];

// OAuth login, consent, PKCE, refresh tokens and revocation belong to the IdP.
// This resource server accepts only signed API tokens for the configured owner.
async function createMcpAuth(settings) {
  const response = await fetch(settings.metadataUrl, { redirect: 'error', signal: AbortSignal.timeout(5000) });
  if (!response.ok) throw new Error('Unable to load MCP OAuth discovery metadata.');
  const metadata = await response.json();
  if (metadata.issuer !== settings.issuer) throw new Error('MCP OAuth discovery issuer does not match MCP_OAUTH_ISSUER.');
  for (const field of ['authorization_endpoint', 'token_endpoint', 'jwks_uri']) {
    mcpUrl(metadata[field], `OAuth ${field}`, settings.production);
  }
  if (!metadata.response_types_supported?.includes('code') ||
      !metadata.code_challenge_methods_supported?.includes('S256')) {
    throw new Error('The MCP OAuth provider must advertise authorization code flow and PKCE S256.');
  }
  const { createRemoteJWKSet, jwtVerify } = await import('jose');
  const keys = createRemoteJWKSet(new URL(metadata.jwks_uri), { timeoutDuration: 5000, cacheMaxAge: 300000 });
  const verifier = {
    async verifyAccessToken(token) {
      let payload;
      try {
        ({ payload } = await jwtVerify(token, keys, {
          issuer: settings.issuer, audience: settings.publicUrl.href,
          algorithms: ['RS256', 'ES256'], requiredClaims: ['sub', 'iat', 'exp', 'scope'],
          maxTokenAge: '15m'
        }));
      } catch (error) {
        // Infrastructure/JWKS outages are server errors, not invalid credentials.
        if (['ERR_JWT_EXPIRED', 'ERR_JWT_CLAIM_VALIDATION_FAILED', 'ERR_JWS_SIGNATURE_VERIFICATION_FAILED',
          'ERR_JWS_INVALID', 'ERR_JWT_INVALID', 'ERR_JOSE_ALG_NOT_ALLOWED', 'ERR_JWKS_NO_MATCHING_KEY',
          'ERR_JOSE_NOT_SUPPORTED'].includes(error.code)) {
          throw new OAuthError(OAuthErrorCode.InvalidToken, 'Invalid or expired access token.');
        }
        throw error;
      }
      if (payload.sub !== settings.ownerSubject || typeof payload.scope !== 'string' ||
          !Number.isSafeInteger(payload.iat) || !Number.isSafeInteger(payload.exp) ||
          payload.exp - payload.iat > 900) {
        throw new OAuthError(OAuthErrorCode.InvalidToken, 'Invalid owner access token.');
      }
      return {
        token, clientId: payload.client_id || payload.azp || payload.sub,
        scopes: payload.scope.split(/\s+/u).filter(Boolean), expiresAt: payload.exp,
        resource: settings.publicUrl
      };
    }
  };
  return { metadata, verifier };
}
module.exports = { createMcpAuth, SCOPES };
