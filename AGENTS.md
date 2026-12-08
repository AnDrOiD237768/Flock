# AGENTS.md

## Project

Flock is a Russian-language site for a game teammate-matching service: static HTML + CSS, browser ES modules, and Supabase (Auth, Postgres, Storage) as the backend. The MVP is implemented end-to-end: registration/login with session restore and route guards, editable profiles with avatar upload, profile games and linked accounts, public player profiles, a lobbies feed with live filters and lobby creation, friends with search and requests, a real-time Flock Chat, a live decency score with moderation penalties and recovery, and interaction-gated player reports reviewed on a moderator page. There is no bundler, build system, package manager, tests, lint, or CI — the browser loads `js/` modules directly and calls Supabase with the publishable/anon key.

The site is hosted on **GitHub Pages** at <https://android237768.github.io/Flock/>. Pages builds directly from the root of the `main` branch (no Actions workflow in the repo), and the published site works with every implemented stage. Pushing to `main` republishes production, so changes must be safe for the live site.

## Layout

- `index.html` at the repository root is a redirect-only stub: it sends `/` to `html/index.html` via `window.location.replace('html/index.html' + window.location.search + window.location.hash)` (preserving query string and hash so Supabase tokens survive), with a `<noscript>` fallback link. It uses no `meta refresh`. It contains no app markup — do not move the real entrypoint here. This redirect is what makes the GitHub Pages root URL work.
- `html/` — every page. The entrypoint is `html/index.html` (canonical page). There are 9 HTML files in this folder, of which 8 are live: `index.html`, `loginPage.html`, `accountPage.html`, `matchPage.html`, `friendsPage.html`, `flockChat.html`, `playerPage.html`, `moderationPage.html`. `mainTemplate.html` is an outdated leftover (see below).
- `css/` — shared design system in `base.css` (tokens, reset, typography, buttons, inputs, cards, header, footer, `.adSlot`), loaded first on every page. Then one page stylesheet per page: `styles.css` (index), `loginStyles.css`, `accountStyles.css`, `matchStyles.css`, `flockChatStyles.css`, `freindsStyles.css` (filename is misspelled; use it as-is), `playerStyles.css`, `moderationStyles.css`.
- `img/` — all shared images and game icons (`dotaLogo.svg`, `cs2Logo.webp`, `fortniteLogo.svg`, `LolLogo.svg`, `valorantLogo.svg`, `roblox.svg`, store logos, avatars).
- `js/` — browser modules:
  - `config.js` — local Supabase URL + publishable/anon key; **gitignored** and therefore absent on GitHub Pages. Never commit secret/service-role keys.
  - `config.example.js` — committed template for `config.js`.
  - `supabase.js` — singleton Supabase client (loaded from the CDN ESM build). It keeps the production project URL and publishable/anon key as `DEFAULT_*` fallbacks, so the static GitHub Pages build works without `config.js`; `config.js` only overrides them locally. Exposes `isSupabaseConfigured()` / `getConfigError()`.
  - `auth.js` — client-side validation (`USERNAME_PATTERN`, `validateAuthForm`, `translateAuthError` for Russian messages) plus `getSession`, `getUser`, `onAuthStateChange`, `signIn`, `signUp`, `signOut`.
  - `bootstrap.js` — renders header/footer, restores auth state and exposes `bootstrapReady`; every page module imports it.
  - `components/header.js` — auth-aware header, nav and mobile burger menu; `components/footer.js` — footer.
  - `lib/dom.js` — `escapeHtml`, `isSafeUrl`, `isSafeImageUrl`, `el`, `debounce`, `toast`. `lib/guards.js` — `getCurrentTarget`, `getNextParam`, `safeNextPath` (open-redirect protection), `loginUrl`, `redirectToLogin`, `requireAuth`, `requireGuest`, `guardAuthenticatedPage`.
  - `pages/` — one entry module per page:
    - `home.js` — landing page is static markup; the module only imports `bootstrap.js`.
    - `auth-page.js` — login/registration in one card (`?mode=login|register`), validation, Russian Supabase errors, redirect to a safe `?next=` target; guests only via `requireGuest`.
    - `account.js` — protected; profile editing, avatar upload/removal in the `avatars` Storage bucket, game selection, Steam/Epic linked accounts, friends sidebar, own decency history and a “Модерация” link shown only when the account has a moderator role.
    - `match.js` — public lobbies feed with live filters (game, decency range, language), member counts, lobby creation/closing, owner profile links, and “open chat” via the `get_or_create_direct_conversation` RPC; guests are sent to login.
    - `friends.js` — protected; username search, incoming/outgoing requests, accept/decline/cancel/remove, friends list, profile links, “write” opens a direct chat.
    - `player.js` — protected; reads `?id=<uuid>`, renders another player’s public profile (avatar, nickname, bio, decency score, games, Steam/Epic), friend-request state, “Написать”, and the report dialog. Reporting is available only when `can_report_player()` allows it (shared direct chat or lobby); own profile links to `accountPage.html`.
    - `moderation.js` — protected + `is_moderator()`; report queue with status filter, report details, severity selection, moderator note, and uphold/reject/duplicate/reviewing decisions via the `resolve_player_report` RPC. Not linked from the main navigation.
    - `chat.js` — protected; dialog list, history, sending, Supabase Realtime on `messages`, read markers, mobile list ⇄ chat mode, deep link `?conversation=<id>`, E2E-шифрование сообщений (только личные диалоги; лобби-чаты идут открытым текстом), маркеры «отправлено/прочитано», ответы на сообщения, счётчик и лимит длины (4000 символов) и защита от спама (8 сообщений за 10 секунд, 40 за минуту).
    - `js/lib/crypto.js` — WebCrypto helpers: ECDH P-256 идентичность, вывод ключа диалога через HKDF(SHA-256), шифрование/расшифровка AES-256-GCM с AAD, самопроверка.
    - `js/lib/keyring.js` — IndexedDB-хранилище приватного ключа аккаунта, публикация публичного ключа в `public.profile_keys`, получение ключей собеседников, шифрование/расшифровка сообщений, сброс ключа.
- `supabase/` — SQL applied manually in the Supabase Dashboard → SQL Editor, in order:
  - `0001_init.sql` — tables, indexes, triggers (`updated_at`, profile-on-signup, `responded_at`), RLS helper functions, strict RLS policies, avatars Storage bucket/policies, and the `get_or_create_direct_conversation(target_user_id)` RPC (security definer + advisory lock, avoids duplicate direct chats).
  - `0002_security_hardening.sql` — column-level `GRANT`/`REVOKE`, direct-chat two-member limit, avatar bucket size/MIME limits, disabled avatar bucket listing, and protection of `decency_score`, `verified_at`, `responded_at`, etc. Safe to re-run.
  - `0003_add_roblox_game.sql` — data migration adding the Roblox game row (idempotent upsert by `slug`).
  - `0004_e2e_receipts_replies.sql` — E2E-шифрование: таблица `profile_keys` (публичные ключи устройств), столбцы `messages.enc_version` (0 = легаси, 1 = E2E) и `messages.reply_to_id`, RPC `mark_conversation_read()`, realtime для `conversation_members`. Запускать после `0001` → `0002`.
  - `0005_chat_limits.sql` — лимиты чата: длина тела до 40000 символов (хватает на E2E-конверт от 4000 символов с эмодзи), индекс `(sender_id, created_at desc)` и `BEFORE INSERT` триггер `enforce_message_limits`: 4000 символов для открытого текста, проверка пустых сообщений и `reply_to_id` из того же диалога, не более 8 сообщений за 10 секунд и 40 за минуту на аккаунт (`security definer` + advisory lock). Лимиты продублированы в `js/pages/chat.js` (`RATE`) только для UI-кулдауна; источник истины — триггер. Запускать после `0004`.
  - `0006_profiles_decency_reports.sql` — чужие профили, жалобы и живая порядочность: `user_roles` (`moderator`/`admin`), `player_reports`, `decency_events`; `can_report_player()` (общий личный диалог или общее лобби), `is_moderator()`, `resolve_player_report()`, `refresh_decency_scores()`; RLS и колоночные `GRANT` (клиент не читает чужие жалобы и не меняет статусы напрямую); триггеры применяют/снимают штраф и пересчитывают `profiles.decency_score`; `SELECT` на `profile_games`/`linked_accounts` открыт авторизованным; ежедневная `pg_cron`-задача восстановления (180 дней на штраф). Запускать после `0005`.
  - `seed.sql` — reference data for `games`, including logo paths to `img/` (run after `0001_init.sql`; a full setup runs `0001` → `0002` → `0003` → `0004` → `0005` → `0006` → `seed`).
- `PLAN.md` — the original implementation plan from before the JS/Supabase work. Its “current code” observations (static pages with no JS, duplicated header/footer) are outdated; use this AGENTS.md and the actual code as the source of truth, not PLAN.md.
- `html/mainTemplate.html` + `css/templateStyle.css` are outdated leftovers, not a live page. Do not use them as a reference; copy page structure from a live page such as `html/index.html`.

## Editing

- Header and footer markup lives only in `js/components/header.js` and `js/components/footer.js`. HTML pages keep empty `<header></header>` and `<footer id="footerContent"></footer>` tags for the components to fill. Change navigation/footer in the components — do not duplicate markup across pages.
- Every page has exactly one entry script, `<script type="module" src="../js/pages/<page>.js"></script>`, and the page module imports `../bootstrap.js`. Keep that one-module-per-page convention. Protected pages (`accountPage.html`, `friendsPage.html`, `flockChat.html`, `playerPage.html`, `moderationPage.html`) must call `guardAuthenticatedPage()`; `loginPage.html` uses `requireGuest`. `playerPage.html` uses the stable `?id=<uuid>` profile UUID, not the mutable username; `moderationPage.html` additionally calls `is_moderator()` and shows an access-denied state for regular users.
- Header class names are inverted: `.right-section` holds the left-side nav links and `.left-section` holds the right-side links. Follow the existing markup when adding links.
- Internal page links are bare filenames (`matchPage.html`); assets always use `../css/...` and `../img/...`. Keep that split. URLs inserted by JS into the document resolve against the HTML page, so use the same `../img/...` form for images.
- UI copy is Russian (`lang="ru"`). Keep new user-facing text Russian, except where an existing page already uses English placeholders (e.g. account page).
- Treat all user content as untrusted: render it with `textContent`/`escapeHtml`, never `innerHTML`, and pass image URLs through `isSafeImageUrl` before assigning `src`. Keep the default avatar fallback (`../img/playerAvatar.svg`).
- Theme: `Manrope` for UI text and `Unbounded` for headings/brand (both from Google Fonts with Cyrillic support). Palette: page background `#0D1015`, surfaces `#151A23` / `#1C222E`, borders `rgba(255, 255, 255, 0.08)`, text `#F3F5F8` / `#9BA3B4`, accent `#2EC56D` (must not change). Responsive behavior uses `@media (max-width: 1024px)`, `@media (max-width: 768px)` and `@media (max-width: 480px)` blocks; `js/components/header.js` provides the mobile burger menu (`navToggle` / `navOpen`), and `js/pages/chat.js` implements the mobile chat mode (list ⇄ chat switching).
- Shared design system lives in `css/base.css`: tokens, reset, typography, buttons, inputs, cards, header, footer and `.adSlot`. Every page links it before its own stylesheet: `<link rel="stylesheet" href="../css/base.css">` then `<link rel="stylesheet" href="../css/<page>Styles.css">`. Do not duplicate header/footer/tokens in page stylesheets — page styles contain only that page's sections. Add new shared components to `base.css`.
- Header markup is a contract with `js/components/header.js`: keep `.right-section`, `.left-section`, `.center-section`, `.mobileNav`, `.navToggle`, `.logo`, the `navOpen` state class, `[data-action="logout"]`, `#mobileNav` and `#footerContent` / `.centerSectionFooter` for the footer. Header columns are ordered with CSS `flex order` (brand → nav → actions) without touching the JS-rendered DOM.
- Ad slots use `.adSlot` from `base.css` with the visible «Реклама» label (`.adSlot__label`), `data-ad-slot` on `.adSlot__content`, and responsive sizes: 728×90 / 300×250 on desktop, 320×100 on mobile. Insert real РСЯ/AdSense code only inside `.adSlot__content`; hide an empty slot with `hidden`. Empty slots (`<aside hidden class="adSlot">` with `.adSlot__placeholder`) are hidden automatically by `.adSlot:has(.adSlot__placeholder) { display: none; }` in `base.css`, so removing the placeholder re-enables the slot — also drop the `hidden` attribute when filling it in.
- Supabase SQL is the backend source of truth. For a full setup apply `0001_init.sql` → `0002_security_hardening.sql` → `0003_add_roblox_game.sql` → `0004_e2e_receipts_replies.sql` → `0005_chat_limits.sql` → `0006_profiles_decency_reports.sql` → `seed.sql`. Put new schema/policy changes in a new numbered migration instead of rewriting already-applied files, keep migrations re-runnable where possible, and keep JS field/table names in sync. RLS is the security boundary: the anon key is public, so never use a service-role key in browser code and never leave a table without RLS.
- RLS helper functions (`is_lobby_member`, `is_lobby_owner`, `can_join_lobby`, `is_conversation_member`, `is_conversation_creator`, `can_add_conversation_member`, `can_report_player`, `is_moderator`) and the `get_or_create_direct_conversation` / `resolve_player_report` RPCs are `security definer` to avoid recursive policy evaluation. Keep that pattern when adding cross-table policies. Because `0002` adds column-level grants, client `insert`/`update` may only touch the explicitly granted columns — do not assume full-row writes.
- Direct chats must be created through the `get_or_create_direct_conversation` RPC (it serializes concurrent calls); do not insert `conversations`/`conversation_members` directly from the client.
- Decency and reports are server-owned: `profiles.decency_score` is recalculated only by `decency_events` triggers, clients insert only `reporter_id, target_id, reason, details` into `player_reports`, and report decisions go through `resolve_player_report()` (moderator-only). A report can be created only when `can_report_player(target_id)` is true, i.e. the users share a direct conversation or a lobby; never relax that to “any profile”.
- Moderators are assigned manually after the migration:
  ```sql
  insert into public.user_roles (profile_id, role)
  select id, 'moderator' from public.profiles where username = 'your_username'
  on conflict (profile_id, role) do nothing;
  ```
  Regular users can read only their own role and their own decency history; they cannot read other players’ reports or call moderation RPCs successfully.

## Hosting and Preview

- **Production:** <https://android237768.github.io/Flock/> — GitHub Pages, source = root of `main`, auto-deployed on push. The whole repository is published (not only `html/`), so `../css`, `../img` and `../js` resolve. The root `index.html` stub redirects to `html/index.html`.
- Production has no `js/config.js` (it is gitignored), so `js/supabase.js` uses its built-in public defaults. Keep those defaults in sync with the Supabase project when it changes; never put a secret key there.
- Supabase → Authentication → URL Configuration must include the Pages origin/paths (`https://android237768.github.io/Flock/...`) in Site URL / Redirect URLs for auth links to work.
- The site is plain static files: do not add a bundler, package manager, server code, or a build step — GitHub Pages serves the repository as-is. Keep all asset/page paths relative; absolute URLs break the `/Flock/` subpath deployment. Anything merged/pushed to `main` goes live immediately.
- **Local preview:** ES modules and Supabase Auth require HTTP; `file://` no longer works. From the repository root:

  ```bash
  python3 -m http.server 8000
  ```

  Then open `http://localhost:8000/` (the root stub redirects to `html/index.html`) or `http://localhost:8000/html/index.html` directly.

## Strict Agent Rules

- DO NOT rename `freindsStyles.css` or `.right-section`/`.left-section` classes unless explicitly asked, as this will break existing pages.
- DO NOT use `mainTemplate.html` as a reference — it is outdated. Copy page structure from a live page (`html/index.html` is the canonical one).
- Keep the root `index.html` a redirect stub to `html/index.html`; do not move app markup there or change the redirect target to an absolute URL.
- When modifying header, footer, or navigation links, change `js/components/header.js` / `js/components/footer.js`, not each HTML page.
- Keep all UI text in Russian. Keep the accent `#2EC56D` and the Manrope/Unbounded typography from `css/base.css`; do not reintroduce Oswald or copy header/footer styles into page stylesheets.
- Do not rename or remove the header/footer contract classes listed in Editing — they are used by `js/components/header.js` and `js/components/footer.js`.
- Always check relative paths: HTML-to-HTML links are bare filenames (`accountPage.html`), assets use `../css/` and `../img/` (mind exact case like `LolLogo.svg`), JS module imports use `./`, `../` from the importing module.
- Never commit `js/config.js` or any Supabase service-role/secret key. Only the publishable/anon key belongs in browser code — including the fallbacks in `js/supabase.js`.
- Keep RLS enabled on every table and verify policies (and column grants from `0002`) for both the `anon` and `authenticated` roles before relying on a query.
- Before adding any JavaScript or backend logic, discuss the architecture in Plan mode first.
- Do not run headless browser tests or osascript checks; the user will test changes manually in the browser.

## Code Quality & Self-Check Rules

- Before finishing any task, verify JS syntax and check that every `getElementById`/`querySelector` matches an existing element in the target HTML/JS-rendered markup. The browser is the only runtime — there is no test suite.
- Supabase PostgREST rules:
  - Always specify explicit foreign key names when embedding tables with multiple FKs (e.g., `owner:profiles!lobbies_owner_id_fkey(...)`).
  - Inside `.or(...)`, always use `and(col.gte.X,col.lte.Y)` syntax for ranges, never raw parentheses around single conditions.
- Keep diffs minimal and focused; do not rewrite working parts of files unnecessarily.
