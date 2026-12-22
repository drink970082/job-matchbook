import type { PublicUrl } from '@/lib/mcp/oauth/public-url'

// The two discovery documents (#421, design section 5.2), built from the public URL alone.
// Stage 1 serves them while nothing issues a token: the endpoints they name answer 404 until the
// authorization server lands. `client_id_metadata_document_supported` waits for the CIMD fetch,
// since claude.ai tries CIMD first whenever it is advertised.

export const SCOPES = ['read', 'read_write'] as const

// RFC 9728 protected resource metadata.
export function protectedResourceMetadata(pub: PublicUrl) {
    return {
        resource: pub.resource,
        authorization_servers: [pub.url],
        scopes_supported: [...SCOPES],
        bearer_methods_supported: ['header'],
    }
}

// RFC 8414 authorization server metadata; the issuer is the public URL.
export function authorizationServerMetadata(pub: PublicUrl) {
    return {
        issuer: pub.url,
        authorization_endpoint: `${pub.url}/authorize`,
        token_endpoint: `${pub.url}/token`,
        registration_endpoint: `${pub.url}/register`,
        revocation_endpoint: `${pub.url}/revoke`,
        response_types_supported: ['code'],
        grant_types_supported: ['authorization_code', 'refresh_token'],
        code_challenge_methods_supported: ['S256'],
        token_endpoint_auth_methods_supported: ['none', 'client_secret_post', 'client_secret_basic'],
        authorization_response_iss_parameter_supported: true,
        // offline_access is accepted and ignored: listed, because Claude asks for it only then.
        scopes_supported: [...SCOPES, 'offline_access'],
    }
}

// The WWW-Authenticate of a 401 on /mcp while OAuth is on (RFC 9728 section 5.1, RFC 6750).
export function bearerChallenge(pub: PublicUrl, tokenSent: boolean): string {
    return `Bearer ${tokenSent ? 'error="invalid_token", ' : ''}resource_metadata="${pub.resourceMetadataUrl}", scope="read_write"`
}
