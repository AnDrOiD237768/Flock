# AGENTS.md

## Project

Flock is a Russian-language prototype site for a game teammate-matching service: static HTML + CSS, browser ES modules, and Supabase (Auth, Postgres, Storage). There is no bundler, build system, package manager, tests, lint, or CI — the browser loads `js/` modules directly and calls Supabase with the publishable/anon key. Page modules are still being filled in stage by stage; every page already loads its module and renders header/footer from JS.

## Layout

- `index.html` at the repository root is a redirect-only stub: it sends `/` to `html/index.html` via `window.location.replace('html/index.html' + window.location.search + window.location.hash)` (preserving query string and hash so Supabase tokens survive), with a `<noscript>` fallback link. It uses no `meta refresh`. It contains no app markup — do not move the real entrypoint here.
- `html/` — every page. The entrypoint is `html/index.html` (canonical page). There are 7 HTML files in this folder, of which 6 are live: `index.html`, `loginPage.html`, `accountPage.html`, `matchPage.html`, `friendsPage.html`, `flockChat.html`. `mainTemplate.html` is an outdated leftover (see below).
- `css/` — shared design system in `base.css` (tokens, reset, typography, buttons, inputs, cards, header, footer, `.adSlot`), loaded first on every page. Then one page stylesheet per page: `styles.css` (index), `loginStyles.css`, `accountStyles.css`, `matchStyles.css`, `flockChatStyles.css`, `freindsStyles.css` (filename is misspelled; use it as-is).
- `img/` — all shared images and game icons (`dotaLogo.svg`, `cs2Logo.webp`, `fortniteLogo.svg`, `LolLogo.svg`, `valorantLogo.svg`, store logos, avatars).
- `js/` — browser modules:
  - `config.js` — local Supabase URL + publishable/anon key; **gitignored**. Never commit real keys.
  - `config.example.js` — committed template for `config.js`.
  - `supabase.js` — singleton Supabase client (loaded from the CDN ESM build) plus `isSupabaseConfigured()` / `getConfigError()`.
  - `auth.js` — `getSession`, `getUser`, `onAuthStateChange`, `signIn`, `signUp`, `signOut`.
  - `bootstrap.js` — renders header/footer, restores auth state and exposes `bootstrapReady`; every page module imports it.
  - `components/header.js` — auth-aware header and nav; `components/footer.js` — footer.
  - `lib/dom.js` — `escapeHtml`, `el`, `debounce`, `toast`. `lib/guards.js` — `loginUrl`, `redirectToLogin`, `requireAuth`, `requireGuest`.
  - `pages/home.js`, `pages/auth-page.js`, `pages/account.js`, `pages/match.js`, `pages/friends.js`, `pages/chat.js` — one entry module per page; currently placeholders that import `bootstrap.js`.
- `supabase/` — SQL applied manually in the Supabase Dashboard → SQL Editor:
  - `0001_init.sql` — tables, indexes, triggers (`updated_at`, profile-on-signup), RLS helper functions, strict RLS policies, avatars Storage bucket/policies.
  - `seed.sql` — reference data for `games`, including logo paths to `img/` (run after `0001_init.sql`).
- `html/mainTemplate.html` + `css/templateStyle.css` are outdated leftovers, not a live page. Do not use them as a reference; copy page structure from a live page such as `html/index.html`.

## Editing

- Header and footer markup lives only in `js/components/header.js` and `js/components/footer.js`. HTML pages keep empty `<header></header>` and `<footer id="footerContent"></footer>` tags for the components to fill. Change navigation/footer in the components — do not duplicate markup across pages.
- Every page has exactly one entry script, `<script type="module" src="../js/pages/<page>.js"></script>`, and the page module imports `../bootstrap.js`. Keep that one-module-per-page convention.
- Header class names are inverted: `.right-section` holds the left-side nav links and `.left-section` holds the right-side links. Follow the existing markup when adding links.
- Internal page links are bare filenames (`matchPage.html`); assets always use `../css/...` and `../img/...`. Keep that split. URLs inserted by JS into the document resolve against the HTML page, so use the same `../img/...` form for images.
- UI copy is Russian (`lang="ru"`). Keep new user-facing text Russian, except where an existing page already uses English placeholders (e.g. account page).
- Theme: `Manrope` for UI text and `Unbounded` for headings/brand (both from Google Fonts with Cyrillic support). Palette: page background `#0D1015`, surfaces `#151A23` / `#1C222E`, borders `rgba(255, 255, 255, 0.08)`, text `#F3F5F8` / `#9BA3B4`, accent `#2EC56D` (must not change). Responsive behavior uses `@media (max-width: 1024px)`, `@media (max-width: 768px)` and `@media (max-width: 480px)` blocks; `js/components/header.js` provides the mobile burger menu (`navToggle` / `navOpen`), and `js/pages/chat.js` implements the mobile chat mode (list ⇄ chat switching).
- Shared design system lives in `css/base.css`: tokens, reset, typography, buttons, inputs, cards, header, footer and `.adSlot`. Every page links it before its own stylesheet: `<link rel="stylesheet" href="../css/base.css">` then `<link rel="stylesheet" href="../css/<page>Styles.css">`. Do not duplicate header/footer/tokens in page stylesheets — page styles contain only that page's sections. Add new shared components to `base.css`.
- Header markup is a contract with `js/components/header.js`: keep `.right-section`, `.left-section`, `.center-section`, `.mobileNav`, `.navToggle`, `.logo`, the `navOpen` state class, `[data-action="logout"]`, `#mobileNav` and `#footerContent` / `.centerSectionFooter` for the footer. Header columns are ordered with CSS `flex order` (brand → nav → actions) without touching the JS-rendered DOM.
- Ad slots use `.adSlot` from `base.css` with the visible «Реклама» label (`.adSlot__label`), `data-ad-slot` on `.adSlot__content`, and responsive sizes: 728×90 / 300×250 on desktop, 320×100 on mobile. Insert real РСЯ/AdSense code only inside `.adSlot__content`; hide an empty slot with `hidden`. Empty slots (`<aside hidden class="adSlot">` with `.adSlot__placeholder`) are hidden automatically by `.adSlot:has(.adSlot__placeholder) { display: none; }` in `base.css`, so removing the placeholder re-enables the slot — also drop the `hidden` attribute when filling it in.
- Supabase SQL is the backend source of truth. Apply changes to `supabase/0001_init.sql` / `seed.sql` first and keep the JS field/table names in sync. RLS is the security boundary: the anon key is public, so never use a service-role key in browser code and never leave a table without RLS.
- RLS helper functions (`is_lobby_member`, `is_lobby_owner`, `can_join_lobby`, `is_conversation_member`, `is_conversation_creator`, `can_add_conversation_member`) are `security definer` to avoid recursive policy evaluation. Keep that pattern when adding cross-table policies.

## Preview

ES modules and Supabase Auth require HTTP; `file://` no longer works. From the repository root:

```bash
python3 -m http.server 8000
```

Then open `http://localhost:8000/` (the root stub redirects to `html/index.html`) or `http://localhost:8000/html/index.html` directly. Deploy the whole repository (not only `html/`), otherwise `../css`, `../img` and `../js` break. Configure Supabase Site URL / Redirect URLs to the deployed pages.

## Strict Agent Rules
- DO NOT rename `freindsStyles.css` or `.right-section`/`.left-section` classes unless explicitly asked, as this will break existing pages.
- DO NOT use `mainTemplate.html` as a reference — it is outdated. Copy page structure from a live page (`html/index.html` is the canonical one).
- Keep the root `index.html` a redirect stub to `html/index.html`; do not move app markup there or change the redirect target to an absolute URL.
- When modifying header, footer, or navigation links, change `js/components/header.js` / `js/components/footer.js`, not each HTML page.
- Keep all UI text in Russian. Keep the accent `#2EC56D` and the Manrope/Unbounded typography from `css/base.css`; do not reintroduce Oswald or copy header/footer styles into page stylesheets.
- Do not rename or remove the header/footer contract classes listed in Editing — they are used by `js/components/header.js` and `js/components/footer.js`.
- Always check relative paths: HTML-to-HTML links are bare filenames (`accountPage.html`), assets use `../css/` and `../img/` (mind exact case like `LolLogo.svg`), JS module imports use `./`, `../` from the importing module.
- Never commit `js/config.js` or any Supabase service-role/secret key. Only the publishable/anon key belongs in browser code.
- Keep RLS enabled on every table and verify policies for both the `anon` and `authenticated` roles before relying on a query.
- Before adding any JavaScript or backend logic, discuss the architecture in Plan mode first.
- Do not run headless browser tests or osascript checks; the user will test changes manually in the browser.
## Code Quality & Self-Check Rules
- Before finishing any task, verify JS syntax using `osascript -l JavaScript` (wrapping the code) and check that every `getElementById`/`querySelector` matches an existing element in the target HTML.
- Supabase PostgREST rules:
  - Always specify explicit foreign key names when embedding tables with multiple FKs (e.g., `owner:profiles!lobbies_owner_id_fkey(...)`).
  - Inside `.or(...)`, always use `and(col.gte.X,col.lte.Y)` syntax for ranges, never raw parentheses around single conditions.
- Keep diffs minimal and focused; do not rewrite working parts of files unnecessarily.
