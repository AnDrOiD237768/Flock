# AGENTS.md

## Project

Flock is a static, Russian-language prototype site for a game teammate-matching service. It is plain HTML + CSS: no JavaScript, no backend, no build system, no package manager, no tests, lint, or CI. Forms and buttons are inert markup.

## Layout

- `html/` — every page. The entrypoint is `html/index.html`; there is no root `index.html`.
- `css/` — one stylesheet per page: `styles.css` (index), `loginStyles.css`, `accountStyles.css`, `matchStyles.css`, `flockChatStyles.css`, `freindsStyles.css` (filename is misspelled; use it as-is).
- `img/` — all shared images.
- `html/mainTemplate.html` + `css/templateStyle.css` are outdated leftovers, not a live page. Do not use them as a reference; copy header/footer structure from `html/index.html`.

## Editing

- Header and footer are duplicated verbatim in all 7 HTML files. Nav or footer changes must be applied to every page; there is no include/templating system.
- Header class names are inverted: `.right-section` holds the left-side nav links and `.left-section` holds the right-side links. Follow the existing markup when adding links.
- Internal page links are bare filenames (`matchPage.html`); assets always use `../css/...` and `../img/...`. Keep that split.
- UI copy is Russian (`lang="ru"`). Keep new user-facing text Russian, except where an existing page already uses English placeholders (e.g. account page).
- Theme: Oswald (Google Fonts), dark palette. Header `#191919`, page background `#101010`, cards `#1A1A1A`, accent green `#2EC56D`, muted text `#8DEEB5` / `#EAEAEA`. There are no media queries; responsive behavior has not been implemented.
- Base reset/header/footer CSS is repeated in each page stylesheet. Extend the relevant page stylesheet rather than adding a shared file unless asked.

## Preview

Open `html/index.html` directly in a browser; `file://` works. No server or build step is required.

## Strict Agent Rules
- DO NOT rename `freindsStyles.css` or `.right-section`/`.left-section` classes unless explicitly asked, as this will break existing pages.
- DO NOT use `mainTemplate.html` as a reference — it is outdated. Always copy header/footer structure from `html/index.html`.
- When modifying header, footer, or navigation links, you MUST apply the exact same change across ALL 7 HTML files in `html/` and verify consistency.
- Keep all UI text in Russian. Maintain the existing Oswald font and dark green color palette.
- Always check relative paths: HTML-to-HTML links are bare filenames (`profile.html`), assets use `../css/` and `../img/` (mind exact case like `steamLogo.svg`).
- Before adding any JavaScript or backend logic, discuss the architecture in Plan mode first.

