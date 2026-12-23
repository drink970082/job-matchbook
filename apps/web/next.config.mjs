/** @type {import('next').NextConfig} */
const nextConfig = {
    output: 'standalone',
    // Every tab is its own dynamic route (#211); re-read it on each navigation instead of
    // serving a 30s client-cached copy that predates a write made on another tab.
    // instrumentationHook: src/instrumentation.ts starts the MCP listener (#257).
    experimental: { staleTimes: { dynamic: 0 }, instrumentationHook: true },
    // The addresses these pages had before.
    async redirects() {
        return [
            { source: '/activity', destination: '/runs', permanent: false },
            { source: '/sources', destination: '/companies', permanent: false },
        ]
    },
    async headers() {
        // Minimal hardening for a single-user localhost app. CSP intentionally permits
        // Next's inline runtime ('unsafe-inline'/'unsafe-eval'); the high-value wins here
        // are clickjacking + MIME-sniff + framing protection, not a strict script CSP.
        return [{
            source: '/:path*',
            headers: [
                { key: 'X-Frame-Options', value: 'DENY' },
                { key: 'X-Content-Type-Options', value: 'nosniff' },
                { key: 'Referrer-Policy', value: 'same-origin' },
                { key: 'Content-Security-Policy', value:
                    "default-src 'self'; script-src 'self' 'unsafe-inline' 'unsafe-eval'; " +
                    "style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; " +
                    "base-uri 'self'; form-action 'self'; frame-ancestors 'none'" },
            ],
        }]
    },
};

export default nextConfig;
