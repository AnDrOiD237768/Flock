Что важно учесть из текущего кода
- Страницы полностью статические, JS нет вообще. Формы (loginPage), кнопки (openChat, .sendButton) и списки (.playerCard, .friend, .friendBlock, .message) — это свёрстанные болванки.
- Header/footer продублированы дословно во всех 7 файлах. Стили header, .left-section, .right-section, .center-section, #footerContent тоже продублированы в каждом CSS. Если убрать эти правила из CSS — шапка «поедет».
- Все страницы лежат в html/, поэтому скрипты подключаются одинаково: ../js/..., ассеты — ../img/....
- #mainContent на каждой странице имеет свой layout (grid во flex, 100vh, фиксированные ширины). Динамический рендер должен вставлять элементы внутрь существующих контейнеров, не меняя обёртки.
- mainTemplate.html устарел (по AGENTS.md) — его не трогаем и не используем как источник шапки.
- Открытие через file:// перестанет работать: ES-модули и Supabase Auth требуют http://localhost.
1. Дедупликация header/footer
Оставляем теги <header> и <footer id="footerContent"> (на них завязан CSS), но один раз очищаем их содержимое и рендерим из JS.
js/components/header.js   → renderHeader({ user, profile })
js/components/footer.js   → renderFooter()
js/bootstrap.js           → await getSession(); renderHeader(); renderFooter(); затем import(page)
- bootstrap.js определяет активную ссылку по имени файла (location.pathname.split('/').pop()) и добавляет класс .active.
- Правая часть шапки становится auth-aware: гость → «Войти / Регистрация», авторизованный → «Аккаунт / Выйти».
- Каждая страница получает ровно один <script type="module" src="../js/pages/<page>.js">; page-модуль первым делом импортирует bootstrap.js.
- Плюсы: правим навигацию в одном месте. Минусы: кратковременный FOUC до выполнения модуля (приемлемо; при желании можно оставить статическую шапку как fallback, но тогда дублирование возвращается).
- После миграции mainTemplate.html лучше удалить, чтобы он не расходился с реальной шапкой.
2. Схема Supabase
Таблицы
profiles (1:1 с auth.users)
- id uuid PK → auth.users(id) on delete cascade
- username citext unique not null (3–24, regex)
- display_name text, avatar_url text, bio text
- language text default 'ru', country_code text
- decency_score int default 10000 check (0..10000) (сейчас в UI «10.000»)
- created_at, updated_at timestamptz
games (справочник)
- id uuid PK, slug text unique (dota2, cs2, fortnite, lol, valorant), name text, logo_url text, is_active bool
profile_games (какие игры у игрока)
- profile_id, game_id — составной PK
- in_game_nick text, rank text, role text, is_favorite bool
linked_accounts (блок Steam/Epic на странице аккаунта)
- id, profile_id, provider text check ('steam','epic'), external_id, display_name, verified_at
- unique(provider, external_id)
lobbies (анкеты/лобби поиска тиммейтов — лента на matchPage)
- id uuid PK, owner_id → profiles, game_id → games
- title text, description text, region text, language text
- slots_total int default 5, status text check ('open','full','closed','expired') default 'open'
- expires_at timestamptz, created_at, updated_at
lobby_members
- lobby_id, profile_id — PK, role text ('owner','member'), joined_at
- unique(lobby_id, profile_id)
friend_requests (заявки + принятые друзья в одной таблице)
- id uuid PK, requester_id, addressee_id → profiles
- status text check ('pending','accepted','declined','blocked','cancelled')
- message text, created_at, responded_at
- check (requester_id <> addressee_id), unique(requester_id, addressee_id), индекс (addressee_id, status)
conversations / conversation_members / messages (для flockChat)
- conversations: id, kind ('direct','lobby'), created_at
- conversation_members: conversation_id, profile_id, last_read_at, PK по паре
- messages: id, conversation_id, sender_id, body text, created_at; индекс (conversation_id, created_at)
Опционально на потом: ratings (оценки порядочности с триггером пересчёта decency_score), reports.
RLS и триггеры (обязательно)
- RLS включить на всех таблицах; клиент использует только anon key.
- profiles: чтение — авторизованным, запись — только своя строка (id = auth.uid()).
- games: чтение всем, запись только через дашборд.
- profile_games, linked_accounts: CRUD только для своей строки.
- lobbies: select — status = 'open' или своя анкета; insert/update/delete — только owner_id = auth.uid().
- lobby_members: select — участникам и для открытых лобби; insert — только себя; delete — себя или владелец лобби.
- friend_requests: select — только участник пары; insert — requester_id = auth.uid(); update — адресат (accept/decline) или отправитель (cancel).
- conversations*/messages: доступ только участникам; messages.insert требует sender_id = auth.uid().
- Триггер handle_new_user на auth.users → создать profiles (username из raw_user_meta_data).
- Триггер set_updated_at.
- Storage: bucket avatars, public read, запись только в папку {auth.uid()}/....
Схему и политики хранить как SQL в supabase/migrations/0001_init.sql, игры — в supabase/seed.sql (применять в SQL Editor дашборда, CLI не обязателен).
3. JS-модули и подключение к страницам
js/
  config.js            # SUPABASE_URL, SUPABASE_ANON_KEY
  supabase.js          # createClient (CDN ESM)
  auth.js              # signUp/signIn/signOut/getSession/requireAuth
  bootstrap.js         # header + footer + auth state, затем page-модуль
  components/
    header.js
    footer.js
  pages/
    home.js
    auth-page.js
    account.js
    match.js
    friends.js
    chat.js
  lib/
    dom.js             # escapeHtml, el(), debounce, toast
    format.js          # даты, числа, decency
    guards.js          # redirect на loginPage?next=...
Страница	Подключаемый модуль	Ответственность
index.html	js/pages/home.js	только шапка/подвал; опционально CTA «Найти тиммейтов»
loginPage.html	js/pages/auth-page.js	вход/регистрация в одной карточке, валидация, ошибки Supabase
accountPage.html	js/pages/account.js	профиль, аватар, игры, привязанные аккаунты, друзья
matchPage.html	js/pages/match.js	фильтры, лента лобби, пагинация, создание анкеты
friendsPage.html	js/pages/friends.js	друзья, входящие/исходящие заявки, поиск по username
flockChat.html	js/pages/chat.js	список диалогов, сообщения, realtime, отправка
Технические детали:
- Supabase SDK: import { createClient } from 'https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2/+esm' в js/supabase.js; остальные модули импортируют готовый клиент.
- Шаблоны карточек (playerCard, friend, friendBlock, message) вынести в <template> на соответствующих страницах и клонировать в JS — так сохраняются существующие классы и CSS без переписывания.
- В HTML добавить только id/name/data-* к существующим полям форм и контейнерам; вёрстку и классы не менять.
- XSS: весь пользовательский текст вставлять через textContent, не innerHTML (кроме статических шаблонов).
- Фильтры matchPage: чекбоксы игр → game_id in (...), диапазоны порядочности → decency_score gte/lte, языки → language in (...); запрос вида lobbies.select('*, owner:profiles(*), game:games(*)').
- Realtime включается только для messages.
Пошаговый план внедрения
Этап 0. Подготовка
- Создать проект Supabase, взять Project URL и anon key.
- Включить Email/Password, настроить Site URL и Redirect URLs (http://localhost:8000/html/loginPage.html).
- Локальный запуск: python3 -m http.server 8000 из корня репозитория, открывать /html/index.html. Деплой — весь репозиторий (не только html/), иначе ../css и ../img сломаются.
Этап 1. Общий каркас
- config.js, supabase.js, bootstrap.js, components/header.js, components/footer.js.
- Очистить header/footer в 7 файлах, подключить page-скрипты.
- Проверка: навигация и вёрстка идентичны текущим, активная ссылка подсвечивается, гость видит «Войти/Регистрация».
Этап 2. БД
- Применить 0001_init.sql + seed.sql, включить RLS, проверить политики из SQL Editor под anon и под тестовым пользователем.
Этап 3. Авторизация
- auth.js + auth-page.js: регистрация (ник → options.data.username), вход, выход, восстановление сессии.
- guards.js: защита accountPage, friendsPage, flockChat; редирект с ?next=.
- Проверка: после регистрации автоматически создан profiles, шапка меняет состояние, после перезагрузки сессия сохраняется.
Этап 4. Профиль
- Загрузка/редактирование profiles, аватар в Storage, выбор игр (profile_games), вывод Steam/Epic из linked_accounts, сайдбар друзей.
- Проверка: данные переживают перезагрузку, чужие профили нельзя изменить (RLS).
Этап 5. Лента тиммейтов
- match.js: рендер лобби, фильтры, пагинация, кнопка «Создать анкету» (модалка/форма с минимальными новыми стилями), «Открыть чат» → создание/поиск direct-диалога.
- Проверка: фильтры дают корректные выборки, пустое состояние и загрузка обработаны.
Этап 6. Друзья
- Поиск по username, отправка/отмена/принятие/отклонение заявок, список друзей; обновление сайдбара на accountPage.
- Проверка: два аккаунта в разных профилях браузера видят заявки друг друга.
Этап 7. Чат
- chat.js: список диалогов, история, отправка, realtime-подписка, last_read_at.
- Проверка: сообщение появляется у второго пользователя без перезагрузки; доступ к чужому диалогу запрещён.
Этап 8. Стабилизация и деплой
- Обработка ошибок/loading/empty, экранирование, лимиты выборок, проверка всех RLS-сценариев.
- Публикация на статическом хостинге, обновление Supabase Site URL/Redirect URLs, проверка HTTPS.
- Удалить mainTemplate.html (или пометить как архив), обновить AGENTS.md: preview теперь через локальный сервер.
