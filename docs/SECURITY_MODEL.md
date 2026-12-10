# Security Model

## Implemented controls

- Project targets and asset URLs are restricted to HTTP(S); URL credentials are rejected.
- `assertPublicHttpUrl` resolves hostnames and rejects private, loopback, link-local, and selected special-use IPv4/IPv6 ranges.
- Playwright routes browser requests through the same public-URL guard; top-level page navigation remains same-origin.
- Asset downloads use manual redirects, revalidate each redirect target, cap redirect count, apply timeouts and byte limits, and stream to disk.
- Crawl interactions use a bounded allowlist-like semantic/label predicate and exclude form controls and destructive/action terms.
- API defaults to loopback binding; CORS origin is configurable.
- AI credentials remain server-side; external sharing requires explicit per-task opt-in.
- Studio file operations reject path traversal and restrict operations to supported files under the reconstruction output.
- Project deletion refuses active crawl/reconstruction work. Filesystem cleanup is limited to resolved, run-owned artifact paths; symlink components are preserved rather than followed.
- The crawl Structure preview serves only files recorded for that run. HTML responses use a sandbox CSP with scripts, forms, connections, frames, objects, and base URLs disabled; resource directives are constrained to that run's preview-resource routes. JavaScript assets are not served for execution.
- The Prettier workflow uses a temporary materialized source tree and a separate output directory. It rejects traversal and symlink paths, keeps the source read-only, and preserves unrelated existing output files.

## Limitations requiring follow-up

- Native `fetch` for `robots.txt` and sitemap resources follows redirects automatically after validating only the initial URL; redirect destinations are not explicitly revalidated. Do not describe redirect protection as complete until corrected and tested.
- DNS is checked before a network connection, but the resolved address is not pinned to the subsequent Node/Chromium connection; DNS rebinding cannot be ruled out.
- The crawler executes the target page's normal JavaScript in an isolated browser context. Requests are routed through URL validation, but browser execution is not equivalent to a hardened remote sandbox.
- No multi-user authentication/RBAC boundary exists; assume local single-user operation.
- Captured-page preview is intentionally non-interactive: JavaScript is disabled and uncaptured network resources are blocked. CSP and iframe sandboxing reduce exposure but are not a substitute for OS-level isolation or a hardened browser sandbox.
- Robots/sitemap handling remains basic. Authentication, access controls, paywalls, DRM, and CAPTCHA are not bypassed.

See [KNOWN_LIMITATIONS.md](./KNOWN_LIMITATIONS.md) for extraction and deployment constraints.
