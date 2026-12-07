-- ============================================================================
-- Flock — начальная схема базы данных Supabase (этап 2).
--
-- Как применять: Supabase Dashboard → SQL Editor → выполнить этот файл целиком,
-- затем выполнить supabase/seed.sql. CLI и локальный Supabase не обязательны.
--
-- Клиент использует только publishable/anon key, поэтому безопасность
-- обеспечивается исключительно RLS-политиками в этом файле.
-- ============================================================================

create extension if not exists citext;

-- ---------------------------------------------------------------------------
-- Таблицы
-- ---------------------------------------------------------------------------

-- Профиль пользователя: одна строка на запись в auth.users.
create table if not exists public.profiles (
    id uuid primary key references auth.users (id) on delete cascade,
    username citext not null,
    display_name text,
    avatar_url text,
    bio text,
    language text not null default 'ru',
    country_code text,
    decency_score integer not null default 10000,
    created_at timestamptz not null default now(),
    updated_at timestamptz not null default now(),

    constraint profiles_username_key unique (username),
    constraint profiles_username_format check (username ~ '^[A-Za-z0-9_]{3,24}$'),
    constraint profiles_display_name_length check (
        display_name is null or char_length(display_name) between 1 and 48
    ),
    constraint profiles_bio_length check (bio is null or char_length(bio) <= 500),
    constraint profiles_country_code_format check (
        country_code is null or country_code ~ '^[A-Z]{2}$'
    ),
    constraint profiles_decency_score_range check (decency_score between 0 and 10000)
);

-- Справочник игр. Заполняется через supabase/seed.sql.
create table if not exists public.games (
    id uuid primary key default gen_random_uuid(),
    slug text not null,
    name text not null,
    logo_url text,
    is_active boolean not null default true,
    sort_order integer not null default 100,
    created_at timestamptz not null default now(),

    constraint games_slug_key unique (slug),
    constraint games_slug_format check (slug ~ '^[a-z0-9]+(?:-[a-z0-9]+)*$'),
    constraint games_name_length check (char_length(name) between 1 and 80)
);

-- Игры, в которые играет пользователь.
create table if not exists public.profile_games (
    profile_id uuid not null references public.profiles (id) on delete cascade,
    game_id uuid not null references public.games (id) on delete cascade,
    in_game_nick text,
    rank text,
    role text,
    is_favorite boolean not null default false,
    created_at timestamptz not null default now(),

    primary key (profile_id, game_id),
    constraint profile_games_nick_length check (
        in_game_nick is null or char_length(in_game_nick) <= 64
    ),
    constraint profile_games_rank_length check (rank is null or char_length(rank) <= 64),
    constraint profile_games_role_length check (role is null or char_length(role) <= 64)
);

-- Привязанные внешние аккаунты (Steam / Epic Games).
create table if not exists public.linked_accounts (
    id uuid primary key default gen_random_uuid(),
    profile_id uuid not null references public.profiles (id) on delete cascade,
    provider text not null,
    external_id text not null,
    display_name text,
    verified_at timestamptz,
    created_at timestamptz not null default now(),

    constraint linked_accounts_provider_check check (provider in ('steam', 'epic')),
    constraint linked_accounts_external_id_not_empty check (char_length(btrim(external_id)) > 0),
    constraint linked_accounts_provider_external_key unique (provider, external_id)
);

-- Анкеты/лобби поиска тиммейтов.
create table if not exists public.lobbies (
    id uuid primary key default gen_random_uuid(),
    owner_id uuid not null references public.profiles (id) on delete cascade,
    game_id uuid not null references public.games (id) on delete restrict,
    title text not null,
    description text,
    region text,
    language text not null default 'ru',
    slots_total integer not null default 5,
    status text not null default 'open',
    expires_at timestamptz,
    created_at timestamptz not null default now(),
    updated_at timestamptz not null default now(),

    constraint lobbies_title_length check (char_length(btrim(title)) between 1 and 100),
    constraint lobbies_description_length check (
        description is null or char_length(description) <= 2000
    ),
    constraint lobbies_slots_total_range check (slots_total between 1 and 100),
    constraint lobbies_status_check check (status in ('open', 'full', 'closed', 'expired'))
);

-- Участники лобби.
create table if not exists public.lobby_members (
    lobby_id uuid not null references public.lobbies (id) on delete cascade,
    profile_id uuid not null references public.profiles (id) on delete cascade,
    role text not null default 'member',
    joined_at timestamptz not null default now(),

    primary key (lobby_id, profile_id),
    constraint lobby_members_role_check check (role in ('owner', 'member'))
);

-- Заявки в друзья и принятые дружеские связи в одной таблице.
create table if not exists public.friend_requests (
    id uuid primary key default gen_random_uuid(),
    requester_id uuid not null references public.profiles (id) on delete cascade,
    addressee_id uuid not null references public.profiles (id) on delete cascade,
    status text not null default 'pending',
    message text,
    created_at timestamptz not null default now(),
    responded_at timestamptz,

    constraint friend_requests_not_self check (requester_id <> addressee_id),
    constraint friend_requests_pair_key unique (requester_id, addressee_id),
    constraint friend_requests_status_check check (
        status in ('pending', 'accepted', 'declined', 'blocked', 'cancelled')
    ),
    constraint friend_requests_message_length check (
        message is null or char_length(message) <= 500
    )
);

-- Диалоги Flock Chat: личные и лобби-чаты.
create table if not exists public.conversations (
    id uuid primary key default gen_random_uuid(),
    kind text not null,
    created_by uuid default auth.uid() references public.profiles (id) on delete set null,
    lobby_id uuid references public.lobbies (id) on delete cascade,
    created_at timestamptz not null default now(),

    constraint conversations_kind_check check (kind in ('direct', 'lobby')),
    constraint conversations_lobby_link_check check (
        (kind = 'direct' and lobby_id is null)
        or (kind = 'lobby' and lobby_id is not null)
    )
);

-- Участники диалога и отметка прочтения.
create table if not exists public.conversation_members (
    conversation_id uuid not null references public.conversations (id) on delete cascade,
    profile_id uuid not null references public.profiles (id) on delete cascade,
    last_read_at timestamptz,
    joined_at timestamptz not null default now(),

    primary key (conversation_id, profile_id)
);

-- Сообщения Flock Chat.
create table if not exists public.messages (
    id uuid primary key default gen_random_uuid(),
    conversation_id uuid not null references public.conversations (id) on delete cascade,
    sender_id uuid not null references public.profiles (id) on delete cascade,
    body text not null,
    created_at timestamptz not null default now(),

    constraint messages_body_length check (char_length(btrim(body)) between 1 and 4000)
);

-- ---------------------------------------------------------------------------
-- Индексы
-- ---------------------------------------------------------------------------

create index if not exists profile_games_game_id_idx
    on public.profile_games (game_id);

create index if not exists linked_accounts_profile_id_idx
    on public.linked_accounts (profile_id);

create index if not exists lobbies_feed_idx
    on public.lobbies (status, game_id, created_at desc);

create index if not exists lobbies_owner_id_idx
    on public.lobbies (owner_id);

create index if not exists lobby_members_profile_id_idx
    on public.lobby_members (profile_id);

create index if not exists friend_requests_addressee_status_idx
    on public.friend_requests (addressee_id, status);

create index if not exists friend_requests_requester_status_idx
    on public.friend_requests (requester_id, status);

create index if not exists conversations_lobby_id_idx
    on public.conversations (lobby_id);

create index if not exists conversation_members_profile_id_idx
    on public.conversation_members (profile_id);

create index if not exists messages_conversation_created_idx
    on public.messages (conversation_id, created_at);

create index if not exists messages_sender_id_idx
    on public.messages (sender_id);

-- ---------------------------------------------------------------------------
-- Триггеры
-- ---------------------------------------------------------------------------

-- Обновление updated_at у профилей и лобби.
create or replace function public.set_updated_at()
returns trigger
language plpgsql
set search_path = public
as $$
begin
    new.updated_at = now();
    return new;
end;
$$;

drop trigger if exists profiles_set_updated_at on public.profiles;
create trigger profiles_set_updated_at
    before update on public.profiles
    for each row execute function public.set_updated_at();

drop trigger if exists lobbies_set_updated_at on public.lobbies;
create trigger lobbies_set_updated_at
    before update on public.lobbies
    for each row execute function public.set_updated_at();

-- Автоматическое создание профиля после регистрации в Supabase Auth.
-- username берётся из raw_user_meta_data.username; если он пустой, занят или
-- содержит недопустимые символы, генерируется безопасный уникальный вариант.
create or replace function public.handle_new_user()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
    v_base text;
    v_username citext;
    v_display_name text;
    v_suffix integer := 0;
begin
    v_base := lower(btrim(coalesce(new.raw_user_meta_data ->> 'username', '')));
    v_base := regexp_replace(v_base, '[^a-z0-9_]+', '_', 'g');
    v_base := btrim(v_base, '_');

    if char_length(v_base) < 3 then
        v_base := 'player_' || substr(replace(new.id::text, '-', ''), 1, 8);
    end if;

    v_base := left(v_base, 24);
    v_username := v_base;

    while exists (
        select 1 from public.profiles as p where p.username = v_username
    ) loop
        v_suffix := v_suffix + 1;

        if v_suffix >= 10000 then
            v_username := 'player_' || substr(replace(new.id::text, '-', ''), 1, 12);
            exit;
        end if;

        v_username := left(v_base, 24 - char_length(v_suffix::text) - 1)
            || '_' || v_suffix::text;
    end loop;

    v_display_name := btrim(coalesce(new.raw_user_meta_data ->> 'display_name', ''));
    if v_display_name = '' then
        v_display_name := v_base;
    end if;

    begin
        insert into public.profiles (id, username, display_name)
        values (new.id, v_username, left(v_display_name, 48));
    exception when unique_violation then
        -- Гонка за одинаковый username: откатываемся к варианту из uuid.
        insert into public.profiles (id, username, display_name)
        values (
            new.id,
            'player_' || substr(replace(new.id::text, '-', ''), 1, 12),
            left(v_display_name, 48)
        )
        on conflict (id) do nothing;
    end;

    return new;
end;
$$;

drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created
    after insert on auth.users
    for each row execute function public.handle_new_user();

-- Фиксируем время ответа на заявку в друзья.
create or replace function public.set_friend_request_responded_at()
returns trigger
language plpgsql
set search_path = public
as $$
begin
    if old.status = 'pending' and new.status <> 'pending' then
        new.responded_at := now();
    end if;
    return new;
end;
$$;

drop trigger if exists friend_requests_set_responded_at on public.friend_requests;
create trigger friend_requests_set_responded_at
    before update on public.friend_requests
    for each row execute function public.set_friend_request_responded_at();

-- ---------------------------------------------------------------------------
-- Вспомогательные функции для RLS.
--
-- SECURITY DEFINER нужен, чтобы политика одной таблицы могла проверить
-- участие в другой без рекурсивного вызова RLS (Postgres иначе выдаёт
-- «infinite recursion detected in policy»).
-- ---------------------------------------------------------------------------

create or replace function public.is_lobby_member(p_lobby_id uuid)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
    select exists (
        select 1
        from public.lobby_members as lm
        where lm.lobby_id = p_lobby_id
          and lm.profile_id = auth.uid()
    );
$$;

create or replace function public.is_lobby_owner(p_lobby_id uuid)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
    select exists (
        select 1
        from public.lobbies as l
        where l.id = p_lobby_id
          and l.owner_id = auth.uid()
    );
$$;

create or replace function public.can_join_lobby(p_lobby_id uuid)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
    select exists (
        select 1
        from public.lobbies as l
        where l.id = p_lobby_id
          and (l.status = 'open' or l.owner_id = auth.uid())
    );
$$;

create or replace function public.is_conversation_member(p_conversation_id uuid)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
    select exists (
        select 1
        from public.conversation_members as cm
        where cm.conversation_id = p_conversation_id
          and cm.profile_id = auth.uid()
    );
$$;

create or replace function public.is_conversation_creator(p_conversation_id uuid)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
    select exists (
        select 1
        from public.conversations as c
        where c.id = p_conversation_id
          and c.created_by = auth.uid()
    );
$$;

-- Создатель может добавлять в личный диалог не больше двух участников,
-- а в лобби-чат — только участников соответствующего лобби.
create or replace function public.can_add_conversation_member(
    p_conversation_id uuid,
    p_profile_id uuid
)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
    select exists (
        select 1
        from public.conversations as c
        where c.id = p_conversation_id
          and c.created_by = auth.uid()
          and (
              (
                  c.kind = 'direct'
                  and (
                      select count(*)
                      from public.conversation_members as cm
                      where cm.conversation_id = c.id
                        and cm.profile_id <> p_profile_id
                  ) < 2
              )
              or (
                  c.kind = 'lobby'
                  and exists (
                      select 1
                      from public.lobby_members as lm
                      where lm.lobby_id = c.lobby_id
                        and lm.profile_id = p_profile_id
                  )
              )
          )
    );
$$;

revoke all on function public.is_lobby_member(uuid) from public;
revoke all on function public.is_lobby_owner(uuid) from public;
revoke all on function public.can_join_lobby(uuid) from public;
revoke all on function public.is_conversation_member(uuid) from public;
revoke all on function public.is_conversation_creator(uuid) from public;
revoke all on function public.can_add_conversation_member(uuid, uuid) from public;
revoke all on function public.can_add_conversation_member(uuid, uuid) from anon;

grant execute on function public.is_lobby_member(uuid) to authenticated;
grant execute on function public.is_lobby_owner(uuid) to authenticated;
grant execute on function public.can_join_lobby(uuid) to authenticated;
grant execute on function public.is_conversation_member(uuid) to authenticated;
grant execute on function public.is_conversation_creator(uuid) to authenticated;
grant execute on function public.can_add_conversation_member(uuid, uuid) to authenticated;

-- ---------------------------------------------------------------------------
-- Row Level Security
-- ---------------------------------------------------------------------------

alter table public.profiles enable row level security;
alter table public.games enable row level security;
alter table public.profile_games enable row level security;
alter table public.linked_accounts enable row level security;
alter table public.lobbies enable row level security;
alter table public.lobby_members enable row level security;
alter table public.friend_requests enable row level security;
alter table public.conversations enable row level security;
alter table public.conversation_members enable row level security;
alter table public.messages enable row level security;

-- profiles: читать может любой авторизованный пользователь,
-- изменять — только свою строку. Создание обычно делает триггер.
drop policy if exists profiles_select_authenticated on public.profiles;
create policy profiles_select_authenticated
    on public.profiles
    for select
    to authenticated
    using (true);

drop policy if exists profiles_insert_own on public.profiles;
create policy profiles_insert_own
    on public.profiles
    for insert
    to authenticated
    with check (id = auth.uid());

drop policy if exists profiles_update_own on public.profiles;
create policy profiles_update_own
    on public.profiles
    for update
    to authenticated
    using (id = auth.uid())
    with check (id = auth.uid());

-- games: публичный справочник, запись — только через дашборд/service role.
drop policy if exists games_select_public on public.games;
create policy games_select_public
    on public.games
    for select
    to anon, authenticated
    using (true);

-- profile_games: пользователь видит и меняет только свои игры.
drop policy if exists profile_games_select_own on public.profile_games;
create policy profile_games_select_own
    on public.profile_games
    for select
    to authenticated
    using (profile_id = auth.uid());

drop policy if exists profile_games_insert_own on public.profile_games;
create policy profile_games_insert_own
    on public.profile_games
    for insert
    to authenticated
    with check (profile_id = auth.uid());

drop policy if exists profile_games_update_own on public.profile_games;
create policy profile_games_update_own
    on public.profile_games
    for update
    to authenticated
    using (profile_id = auth.uid())
    with check (profile_id = auth.uid());

drop policy if exists profile_games_delete_own on public.profile_games;
create policy profile_games_delete_own
    on public.profile_games
    for delete
    to authenticated
    using (profile_id = auth.uid());

-- linked_accounts: внешние аккаунты видит и меняет только владелец.
drop policy if exists linked_accounts_select_own on public.linked_accounts;
create policy linked_accounts_select_own
    on public.linked_accounts
    for select
    to authenticated
    using (profile_id = auth.uid());

drop policy if exists linked_accounts_insert_own on public.linked_accounts;
create policy linked_accounts_insert_own
    on public.linked_accounts
    for insert
    to authenticated
    with check (profile_id = auth.uid());

drop policy if exists linked_accounts_update_own on public.linked_accounts;
create policy linked_accounts_update_own
    on public.linked_accounts
    for update
    to authenticated
    using (profile_id = auth.uid())
    with check (profile_id = auth.uid());

drop policy if exists linked_accounts_delete_own on public.linked_accounts;
create policy linked_accounts_delete_own
    on public.linked_accounts
    for delete
    to authenticated
    using (profile_id = auth.uid());

-- lobbies: открытые анкеты видны всем авторизованным, закрытые — владельцу
-- и участникам. Изменять анкету может только владелец.
drop policy if exists lobbies_select_visible on public.lobbies;
create policy lobbies_select_visible
    on public.lobbies
    for select
    to authenticated
    using (
        status = 'open'
        or owner_id = auth.uid()
        or public.is_lobby_member(id)
    );

drop policy if exists lobbies_insert_owner on public.lobbies;
create policy lobbies_insert_owner
    on public.lobbies
    for insert
    to authenticated
    with check (owner_id = auth.uid());

drop policy if exists lobbies_update_owner on public.lobbies;
create policy lobbies_update_owner
    on public.lobbies
    for update
    to authenticated
    using (owner_id = auth.uid())
    with check (owner_id = auth.uid());

drop policy if exists lobbies_delete_owner on public.lobbies;
create policy lobbies_delete_owner
    on public.lobbies
    for delete
    to authenticated
    using (owner_id = auth.uid());

-- lobby_members: состав открытого лобби виден авторизованным, закрытого —
-- только участникам и владельцу. Вступить можно только собой и только в
-- открытое лобби (или в своё). Выйти — собой, удалить участника — владелец.
drop policy if exists lobby_members_select_visible on public.lobby_members;
create policy lobby_members_select_visible
    on public.lobby_members
    for select
    to authenticated
    using (
        public.is_lobby_member(lobby_id)
        or public.is_lobby_owner(lobby_id)
        or exists (
            select 1
            from public.lobbies as l
            where l.id = lobby_members.lobby_id
              and l.status = 'open'
        )
    );

drop policy if exists lobby_members_insert_self on public.lobby_members;
create policy lobby_members_insert_self
    on public.lobby_members
    for insert
    to authenticated
    with check (
        profile_id = auth.uid()
        and public.can_join_lobby(lobby_id)
        and (
            role = 'member'
            or (role = 'owner' and public.is_lobby_owner(lobby_id))
        )
    );

drop policy if exists lobby_members_delete_self_or_owner on public.lobby_members;
create policy lobby_members_delete_self_or_owner
    on public.lobby_members
    for delete
    to authenticated
    using (
        profile_id = auth.uid()
        or public.is_lobby_owner(lobby_id)
    );

-- friend_requests: заявку видит только пара участников. Создать заявку может
-- только отправитель; адресат принимает/отклоняет, отправитель отменяет.
drop policy if exists friend_requests_select_participant on public.friend_requests;
create policy friend_requests_select_participant
    on public.friend_requests
    for select
    to authenticated
    using (requester_id = auth.uid() or addressee_id = auth.uid());

drop policy if exists friend_requests_insert_requester on public.friend_requests;
create policy friend_requests_insert_requester
    on public.friend_requests
    for insert
    to authenticated
    with check (requester_id = auth.uid() and status = 'pending');

drop policy if exists friend_requests_update_addressee on public.friend_requests;
create policy friend_requests_update_addressee
    on public.friend_requests
    for update
    to authenticated
    using (addressee_id = auth.uid() and status = 'pending')
    with check (
        addressee_id = auth.uid()
        and status in ('accepted', 'declined', 'blocked')
    );

drop policy if exists friend_requests_update_requester_cancel on public.friend_requests;
create policy friend_requests_update_requester_cancel
    on public.friend_requests
    for update
    to authenticated
    using (requester_id = auth.uid() and status = 'pending')
    with check (requester_id = auth.uid() and status = 'cancelled');

-- Этап 6: любой участник заявки может удалить её (разрыв дружбы или отмена своей заявки).
drop policy if exists friend_requests_delete_participant on public.friend_requests;
create policy friend_requests_delete_participant
    on public.friend_requests
    for delete
    to authenticated
    using (requester_id = auth.uid() or addressee_id = auth.uid());

-- conversations: видны создателю и участникам. Создатель добавляет участников.
drop policy if exists conversations_select_member on public.conversations;
create policy conversations_select_member
    on public.conversations
    for select
    to authenticated
    using (
        created_by = auth.uid()
        or public.is_conversation_member(id)
    );

drop policy if exists conversations_insert_creator on public.conversations;
create policy conversations_insert_creator
    on public.conversations
    for insert
    to authenticated
    with check (
        created_by = auth.uid()
        and (
            kind = 'direct'
            or (kind = 'lobby' and public.is_lobby_member(lobby_id))
        )
    );

drop policy if exists conversations_delete_creator on public.conversations;
create policy conversations_delete_creator
    on public.conversations
    for delete
    to authenticated
    using (created_by = auth.uid());

-- conversation_members: читают участники (и создатель до добавления состава),
-- добавлять участников может только создатель, last_read_at обновляет каждый
-- для своей строки.
drop policy if exists conversation_members_select_member on public.conversation_members;
create policy conversation_members_select_member
    on public.conversation_members
    for select
    to authenticated
    using (
        public.is_conversation_member(conversation_id)
        or public.is_conversation_creator(conversation_id)
    );

drop policy if exists conversation_members_insert_creator_or_member on public.conversation_members;
drop policy if exists conversation_members_insert_creator on public.conversation_members;
create policy conversation_members_insert_creator
    on public.conversation_members
    for insert
    to authenticated
    with check (
        public.can_add_conversation_member(conversation_id, profile_id)
    );

drop policy if exists conversation_members_update_own on public.conversation_members;
create policy conversation_members_update_own
    on public.conversation_members
    for update
    to authenticated
    using (profile_id = auth.uid())
    with check (profile_id = auth.uid());

drop policy if exists conversation_members_delete_self_or_creator on public.conversation_members;
create policy conversation_members_delete_self_or_creator
    on public.conversation_members
    for delete
    to authenticated
    using (
        profile_id = auth.uid()
        or public.is_conversation_creator(conversation_id)
    );

-- messages: доступ только участникам диалога; отправлять можно только от
-- своего имени.
drop policy if exists messages_select_member on public.messages;
create policy messages_select_member
    on public.messages
    for select
    to authenticated
    using (public.is_conversation_member(conversation_id));

drop policy if exists messages_insert_member on public.messages;
create policy messages_insert_member
    on public.messages
    for insert
    to authenticated
    with check (
        sender_id = auth.uid()
        and public.is_conversation_member(conversation_id)
    );

drop policy if exists messages_update_own on public.messages;
create policy messages_update_own
    on public.messages
    for update
    to authenticated
    using (
        sender_id = auth.uid()
        and public.is_conversation_member(conversation_id)
    )
    with check (
        sender_id = auth.uid()
        and public.is_conversation_member(conversation_id)
    );

drop policy if exists messages_delete_own on public.messages;
create policy messages_delete_own
    on public.messages
    for delete
    to authenticated
    using (
        sender_id = auth.uid()
        and public.is_conversation_member(conversation_id)
    );

-- ---------------------------------------------------------------------------
-- Права на колонки (K-1, M-1, M-2, M-3).
--
-- RLS ограничивает строки, а GRANT/REVOKE ниже сужают набор колонок, которые
-- клиент может читать и менять. Supabase по умолчанию выдаёт anon и
-- authenticated полный набор прав на таблицы public, поэтому сначала снимаем
-- табличные INSERT/UPDATE, затем выдаём права только на нужные колонки.
-- SELECT/DELETE не трогаем: они нужны страницам и остаются под RLS.
-- ---------------------------------------------------------------------------

-- K-1: участник диалога может обновлять только отметку прочтения.
revoke update on public.conversation_members from authenticated;
revoke update on public.conversation_members from anon;
grant update (last_read_at) on public.conversation_members to authenticated;

-- M-1: profiles — пользователь меняет только публичные поля профиля.
-- decency_score, created_at и updated_at остаются недоступны клиенту.
revoke insert, update on public.profiles from authenticated;
revoke insert, update on public.profiles from anon;
grant insert (id, username, display_name) on public.profiles to authenticated;
grant update (username, display_name, avatar_url, bio, language, country_code)
    on public.profiles to authenticated;

-- M-2: linked_accounts — verified_at и created_at ставит только сервер.
revoke insert, update on public.linked_accounts from authenticated;
revoke insert, update on public.linked_accounts from anon;
grant insert (profile_id, provider, external_id, display_name)
    on public.linked_accounts to authenticated;
grant update (external_id, display_name)
    on public.linked_accounts to authenticated;

-- M-3: friend_requests — участники заявки неизменяемы, responded_at ставит
-- триггер set_friend_request_responded_at.
revoke insert, update on public.friend_requests from authenticated;
revoke insert, update on public.friend_requests from anon;
grant insert (requester_id, addressee_id, status, message)
    on public.friend_requests to authenticated;
grant update (status) on public.friend_requests to authenticated;

-- ---------------------------------------------------------------------------
-- Storage: публичный bucket avatars.
-- Загружать/менять/удалять файлы можно только в своей папке {auth.uid()}/...
-- ---------------------------------------------------------------------------

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values (
    'avatars',
    'avatars',
    true,
    5242880,
    array['image/png', 'image/jpeg', 'image/webp', 'image/gif']
)
on conflict (id) do update
set public = excluded.public,
    file_size_limit = excluded.file_size_limit,
    allowed_mime_types = excluded.allowed_mime_types;

-- Публичный bucket отдаёт файлы по прямым ссылкам без SELECT-политики.
-- Политику avatars_public_read не создаём: она разрешала листинг всех файлов.
drop policy if exists avatars_public_read on storage.objects;

-- SELECT только в собственной папке: нужен Storage API для upsert-загрузки
-- (проверка существования объекта), но не открывает листинг всего бакета.
drop policy if exists avatars_select_own on storage.objects;
create policy avatars_select_own
    on storage.objects
    for select
    to authenticated
    using (
        bucket_id = 'avatars'
        and (storage.foldername(name))[1] = auth.uid()::text
    );

drop policy if exists avatars_insert_own on storage.objects;
create policy avatars_insert_own
    on storage.objects
    for insert
    to authenticated
    with check (
        bucket_id = 'avatars'
        and (storage.foldername(name))[1] = auth.uid()::text
    );

drop policy if exists avatars_update_own on storage.objects;
create policy avatars_update_own
    on storage.objects
    for update
    to authenticated
    using (
        bucket_id = 'avatars'
        and (storage.foldername(name))[1] = auth.uid()::text
    )
    with check (
        bucket_id = 'avatars'
        and (storage.foldername(name))[1] = auth.uid()::text
    );

drop policy if exists avatars_delete_own on storage.objects;
create policy avatars_delete_own
    on storage.objects
    for delete
    to authenticated
    using (
        bucket_id = 'avatars'
        and (storage.foldername(name))[1] = auth.uid()::text
    );

-- ---------------------------------------------------------------------------
-- Realtime (этап 7): живые сообщения Flock Chat.
--
-- Realtime работает только для таблиц, добавленных в публикацию
-- supabase_realtime. Скрипт идемпотентен: повторный запуск ничего не ломает.
-- RLS на messages уже ограничивает события участниками диалога.
-- ---------------------------------------------------------------------------

do $$
begin
    if exists (
        select 1 from pg_publication where pubname = 'supabase_realtime'
    ) and not exists (
        select 1
        from pg_publication_tables
        where pubname = 'supabase_realtime'
          and schemaname = 'public'
          and tablename = 'messages'
    ) then
        execute 'alter publication supabase_realtime add table public.messages';
    end if;
end;
$$;

-- ---------------------------------------------------------------------------
-- Этап 7: личный диалог для двух участников.
--
-- RLS разрешает создателю добавить в диалог только себя, поэтому второго
-- участника нельзя вставить напрямую с клиента. SECURITY DEFINER обходит это
-- ограничение, но функция сама фиксирует текущего пользователя как создателя,
-- а второго участника берёт только из аргумента.
-- ---------------------------------------------------------------------------

create or replace function public.get_or_create_direct_conversation(target_user_id uuid)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
    v_user_id uuid := auth.uid();
    v_conversation_id uuid;
begin
    if v_user_id is null then
        raise exception 'Требуется авторизация.' using errcode = '28000';
    end if;

    if target_user_id is null or target_user_id = v_user_id then
        raise exception 'Некорректный участник диалога.' using errcode = '22023';
    end if;

    -- Сериализуем параллельные вызовы для одной пары пользователей, чтобы
    -- одновременные запросы не создали два одинаковых личных диалога.
    perform pg_advisory_xact_lock(
        hashtextextended(
            least(v_user_id, target_user_id)::text
                || ':' || greatest(v_user_id, target_user_id)::text,
            0
        )
    );

    select c.id
    into v_conversation_id
    from public.conversations as c
    join public.conversation_members as me
        on me.conversation_id = c.id
       and me.profile_id = v_user_id
    join public.conversation_members as other
        on other.conversation_id = c.id
       and other.profile_id = target_user_id
    where c.kind = 'direct'
      and (
          select count(*)
          from public.conversation_members as cm
          where cm.conversation_id = c.id
      ) = 2
    order by c.created_at asc
    limit 1;

    if v_conversation_id is not null then
        return v_conversation_id;
    end if;

    insert into public.conversations (kind, created_by)
    values ('direct', v_user_id)
    returning id into v_conversation_id;

    insert into public.conversation_members (conversation_id, profile_id)
    values
        (v_conversation_id, v_user_id),
        (v_conversation_id, target_user_id);

    return v_conversation_id;
end;
$$;

revoke all on function public.get_or_create_direct_conversation(uuid) from public;
revoke all on function public.get_or_create_direct_conversation(uuid) from anon;
grant execute on function public.get_or_create_direct_conversation(uuid) to authenticated;

-- Сбрасываем кеш схемы PostgREST, чтобы изменения прав применились сразу.
notify pgrst, 'reload schema';
