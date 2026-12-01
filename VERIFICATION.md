# Agora verification

The application was built and exercised in the selected Linux cloud workspace with Node.js 24 and Chromium. The browser suite used the production server and a resettable in-memory database. The persistence checks used a temporary SQLite file.

## Results

| Check | Result |
| --- | --- |
| Install, TypeScript and production build | `npm ci` and `npm run build` passed. Both the Vite client bundle and compiled Node server were generated. |
| Development workflow | Started with `npm run dev`. The health endpoint returned ready and Vite served the React entry point. |
| Node test suite | 19 passed, 0 skipped. Includes routing and pinning, all 9 mode plans and API runs, SSE, pause/resume, intervention, stop/skip, retries, quota, timeout, persistence, attachments including Poppler extraction, backup/restore, official App Server protocol fixture and a local compatible HTTP adapter fixture. |
| Chromium Playwright | 5 passed. Includes demo layout, group streaming, mention keyboard selection, GFM/code/math, room creation and participant configuration, presets, text upload, branching, provider errors and cancellation. |
| Browser accessibility | No axe WCAG 2/2.1 A/AA violations in the tested desktop chat in light and dark modes. Manual checks covered keyboard focus, modal controls, chat drafts and drawers. |
| Design checks | Ran UI/UX Pro Max’s design-system search, Taste’s palette/type dealer, and the checksum-verified Impeccable engine. Impeccable 0.1.33 returned zero source findings for `src/` and `index.html`. The final Chromium scan returned zero primary findings and one advisory about a short last line in a demo paragraph. Used the repository’s Web Interface Guidelines for a manual code audit. |

## Attachment upgrade

- Uploaded and downloaded an exact 50,000,000-byte file and selected a relevant passage near its end within a configured model budget. Oversized declared and chunked requests returned HTTP 413.
- Tested ten-file drafts and messages, duplicate and cross-room reference validation, and portable archive restore after restart and branching.
- Extracted through page 200 from a 201-page PDF. Verified the automatic PDF.js fallback with Poppler unavailable on PATH.
- Verified upload progress, cancellation, and a scrollable ten-file draft in Chromium. The upload state passed the same axe A/AA checks as the desktop chat.

## Visual review

| Screen | Capture |
| --- | --- |
| First-run conversation, 1366×768 | [Light](docs/screenshots/01-demo-1366x768.png) |
| Desktop, 1920×1080 | [Light](docs/screenshots/02-demo-1920x1080.png) · [Dark](docs/screenshots/03-dark-1920x1080.png) |
| Narrow screen, 390×844 | [Chat](docs/screenshots/04-narrow-390x844.png) · [Participant drawer](docs/screenshots/05-narrow-participants.png) |
| Active conversation | [Streaming](docs/screenshots/06-streaming.png) · [Long Markdown](docs/screenshots/07-markdown.png) |
| Usage and routing | [Usage log](docs/screenshots/08-usage.png) |
| Empty and configuration states | [Empty room](docs/screenshots/09-empty-room.png) · [Participant](docs/screenshots/10-participant.png) · [Providers](docs/screenshots/11-providers.png) |
| Error state | [Mock authentication error](docs/screenshots/12-provider-error.png) |

The first review found that desktop chat opened partway through the seeded conversation. Model and reasoning metadata moved into the author line and room loading received its own state. The second review shortened reply previews, tuned the 1366×768 reading measure and spacing, reduced the participant editor’s initial disclosure, and increased phone control sizes. The final detector pass led to larger metadata text and a narrower reading width. The final 1366×768 capture shows all six seeded messages and the composer. Impeccable captured the chat at all three representative viewport sizes using the installed Chromium.

## Scope and limitations

- No live accounts, paid calls, actual Codespaces forwarding, or physical Chromebook were tested. The Codex App Server and compatible gateway checks used test doubles. Vendor APIs other than the compatible fixture were implemented against their documented transports and still need a live smoke test with an eligible account.
- Adjustable reasoning levels come from the Mock or Codex catalog. Other HTTP adapters use provider defaults because their implemented discovery endpoints do not advertise a common set of selectable levels.
- PDFs use selectable text through Poppler or PDF.js. Scanned PDFs without selectable text are available as original downloads. Provider and model capabilities determine whether an uploaded image is forwarded.
- The current UI copy is English. The input, mentions, storage and transcript preserve Unicode, with platform fallback fonts for Korean.
