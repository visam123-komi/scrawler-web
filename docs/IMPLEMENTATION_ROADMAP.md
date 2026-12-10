# Implementation Roadmap

The roadmap tracks the existing 11 implementation phases without treating unverified work as complete.

| Phase | Scope | Status |
| --- | --- | --- |
| 1. Audit | Map workflows, existing data, risks, and limitations before changes. | Complete for the current workspace update. |
| 2. Backend asset foundation | Persist assets, metadata, source provenance, outcomes, and limits. | Implemented. |
| 3. Discovery improvements | Inspect HTML, DOM, CSS/JS, browser observations, and bounded interactions. | Implemented; bounded and best-effort, not exhaustive. |
| 4. Archive improvements | Export captured pages/assets with rewritten references and outcome manifest. | Implemented. |
| 5. API and shared types | Serve project, crawl, asset, structure, preview, and formatting workflows. | Implemented. |
| 6. Design foundation | Apply graphite tokens, typography, and focus states. | Implemented. |
| 7. Application shell | Responsive navigation and contextual project views. | Implemented. |
| 8. Page redesign | Project, crawl, assets, analysis, reconstruction, Studio, and Structure views. | Implemented. |
| 9. Interaction and responsive refinement | Confirmations, toasts, empty/loading/error states, responsive controls. | Substantially implemented; manual assistive-technology/device checks remain. |
| 10. Regression testing | API and component regressions, local fixture coverage, workflow tests. | Automated API and component coverage exists; full browser E2E and real-browser crawler fixture are still outstanding. |
| 11. Documentation | Keep behavior and limits synchronized with implementation. | Updated for the current Structure and formatting workflows. |

## Follow-up verification

1. Add browser E2E coverage for project creation/deletion, crawl cancellation, Structure navigation, and formatted-copy export.
2. Measure preview latency before/after caching under equivalent fixtures; do not infer performance gains without measurements.
3. Perform keyboard, screen-reader, contrast, tablet, and mobile verification.
4. Continue improving extraction only with controlled fixtures and evidence; preserve SSRF checks, accurate failure states, and explicit limits.

See [IMPLEMENTATION_STATUS.md](./IMPLEMENTATION_STATUS.md), [TESTING_STRATEGY.md](./TESTING_STRATEGY.md), and [KNOWN_LIMITATIONS.md](./KNOWN_LIMITATIONS.md).
