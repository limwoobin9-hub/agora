# Agora design system

Agora is an everyday workspace for a personal conversation with multiple AI participants. The conversation occupies the central reading column. Room navigation stays on the left, while people, models and call controls stay on the right. At narrower widths, the sidebars open as drawers. The browser starts directly in the demo.

## Visual tokens

| Purpose | Light | Dark |
| --- | --- | --- |
| Conversation canvas | `#fdfdfb` | `#1a211d` |
| Navigation surface | `#f2f3ef` | `#202823` |
| Room controls | `#f8f9f6` | `#202823` |
| Input and dialog surface | `#ffffff` | `#262e28` |
| Primary text | `#212a24` | `#ebf0ea` |
| Secondary text | `#525e55` | `#a8b8ac` |
| Border | `#dfe4dc` | `#3b4940` |
| Action and focus | `#285a44` | `#aaddbd` |
| Error | `#9a352c` | `#f5a299` |

Figtree is bundled locally. Korean text uses the browser’s installed Korean font or platform fallback. Model IDs, table numerals, and code use appropriate technical styles. Conversation text is about 14–15 px on desktop with a reading width of 56ch. Compact spacing at shorter desktop sizes keeps the conversation and composer in view. Functional metadata uses a minimum size of 11 px.

Spacing groups controls with 4–8 px between related elements, 12–16 px within sections, and 20–30 px around major surfaces. Rows and controls use 5–9 px corner radii. Elevation is reserved for menus, the composer, and dialogs. The arch mark represents the public meeting space. Tint and distinct geometric monograms distinguish reply authors. Lucide supplies action icons.

## Interaction

- Drawer controls and resize separators support keyboard interaction. Dialogs use the browser’s native focus management. Focus, selection, caret and scrollbars follow theme tokens.
- Models and reasoning appear in the author line. The routing rationale opens from that line, keeping response content readable. Simulated messages always have a **MOCK** label.
- A reply preview jumps to its source. The composer exposes recipients, attachments, call estimates and cancellation next to the send button.
- Motion is limited to streaming activity and honors reduced-motion settings. Dark mode also sets the native color scheme.
- UI/UX Pro Max recommended sparse, high-contrast surfaces and low motion. Taste suggested a forest palette and a screen centered on live product content. The shipped colors are adapted for sustained reading in both themes. The Web Design Guidelines audit informed the skip link, visible focus, input and icon labels, stable number widths, drawer dismissal and touch spacing.
