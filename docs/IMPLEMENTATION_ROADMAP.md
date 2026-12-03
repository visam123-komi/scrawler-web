# Implementation Roadmap

This roadmap follows the 11 phases in the Scrawler master implementation prompt. A phase is not considered complete merely because related code exists; its stated scope and verification must also be satisfied.

## Phase status

| Phase | Scope | Status |
| --- | --- | --- |
| 1. Audit | Map the existing repository, workflows, risks, and limitations. | Complete as an initial audit; this final audit records the current state. |
| 2. Backend Asset Foundation | Persist assets, normalize and deduplicate, extract metadata, track outcomes, and enforce limits. | Substantially implemented; content deduplication, unknown resources, and metadata coverage remain partial. |
| 3. Discovery Improvements | HTML/DOM/CSS/JS/network/Performance discovery, lazy loading, bounded safe interactions. | Substantially implemented; there is no dedicated request-count/depth budget, and real-browser coverage is missing. |
| 4. Archive Improvements | Register assets, generate stable paths and manifest, and tolerate partial failures. | Substantially implemented; archive membership is reported, but archive paths are not persisted back to inventory records. |
| 5. API and Shared Types | Expose real inventory/reporting with validation, pagination, and filtering. | Partially implemented; run-level listing, category/status filters, pagination, and report exist; MIME/source filters, sorting, and detail routes do not. |
| 6. Design Foundation | Establish the graphite monochrome design system and reusable visual foundations. | Implemented: graphite tokens, silver wordmark without decorative logo icon, semantic-only status colors, typography, and `:focus-visible` states. |
| 7. Application Shell | Implement the specified sidebar, contextual topbar, and responsive navigation. | Implemented: collapsible sidebar with Overview/Projects/AI Configuration only, contextual topbar with breadcrumb/actions, and labeled mobile/tablet navigation. |
| 8. Page Redesign | Redesign Overview, Projects, Project Overview, Crawl, Assets, Analysis, Reconstruction, Studio, and AI Configuration. | Implemented: all 9 pages/tabs redesigned using real backend data, underline tabs, Assets drawer/safe preview/filters/sorting, Analysis swatches/evidence, Reconstruction starter disclosure, and Studio collapsible panels. |
| 9. Interaction and Responsive Refinement | Add functional dialogs/drawers, feedback/loading/empty states, and responsive behavior. | Partial legacy responsiveness and basic inline states exist; the specified dialogs, drawers, toasts, skeletons, and full responsive workflows are missing. |
| 10. Regression Testing | Verify existing workflows and new asset behavior across API, crawler, archive, and UI. | Partial; API tests, typecheck, and builds pass, but there are no frontend component/E2E tests or complete workflow smoke tests. |
| 11. Documentation | Keep documentation aligned with the actual implementation and limitations. | Partial; this audit updates the implementation records, but documentation must continue to be updated alongside future phases. |

## Recommended next work

1. Complete Phase 6: define and apply graphite tokens, remove the blue/purple identity and decorative logo, and add accessible focus and typography foundations.
2. Complete Phase 7: replace unsupported shell controls/navigation with the specified Overview, Projects, and AI Configuration navigation; make the topbar contextual.
3. Implement Phase 8 in order, starting with project tabs and a dedicated Assets page. Preserve existing project/crawl/reconstruction/Studio workflows.
4. Complete Phase 9: asset details and safe previews, filters/sorting, loading/error/empty states, confirmations, feedback, and tablet/mobile navigation and Studio panels.
5. Before expanding crawler behavior, close the redirect-validation gap for native robots/sitemap requests; then address content deduplication, unknown/data/blob resource handling, and missing metadata according to user-approved scope.
6. Add focused browser/React tests and controlled local-fixture crawl tests; then run the full regression and manual smoke checklist for Phase 10.
7. Keep Phase 11 documentation synchronized with verified behavior; do not mark the project complete until all required phases are verified.

Do not infer or add phases beyond the 11 phases in the master prompt. Do not remove working features or reset local data while completing this roadmap.
