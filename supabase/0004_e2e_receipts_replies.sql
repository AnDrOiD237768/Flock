-- ============================================================================
-- Flock — миграция 0004: сквозное шифрование, ответы и отметки «прочитано».
--
-- Как применять: Supabase Dashboard → SQL Editor → выполнить файл целиком.
-- Повторный запуск безопасен: все объекты создаются с if not exists / or replace,
-- политики и ограничения пересоздаются.
--
-- Что делает:
--   1) profile_keys — публичные ключи устройств (X25519-подобная схема на
--      WebCrypto ECDH P-256). Приватный ключ на сервер не попадает никогда.
--   2) messages.enc_version — 0 = легаси-plaintext, 1 = E2E-конверт e2e1:...
--   3) messages.reply_to_id — ответ на конкретное сообщение.
--   4) mark_conversation_read() — серверная отметка last_read_at (без
--      зависимости от часов клиента), нужна для «прочитано».
--   5) Realtime для conversation_members — живые отметки о прочтении.
--
-- Клиент остаётся на publishable/anon ключе: RLS — граница безопасности.
-- Тела сообщений при enc_version = 1 сервер прочитать не может.
-- ============================================================================

-- ---------------------------------------------------------------------------
-- 1. Публичные ключи профилей.
--
-- Один ключ на аккаунт. Ключ неизменяем: update не выдан, «сброс ключа» —
-- это delete + insert новой строки (старые сообщения при этом не читаются).
-- ---------------------------------------------------------------------------

create table if not exists public.profile_keys (
    profile_id uuid primary key references public.profiles (id) on delete cascade,
    public_key text not null,
    created_at timestamptz not null default now(),

    constraint profile_keys_public_key_length
        check (char_length(public_key) between 16 and 4096)
);

alter table public.profile_keys enable row level security;

-- Публичные ключи нужны всем авторизованным: без ключа собеседника нельзя
-- вывести общий секрет диалога.
drop policy if exists profile_keys_select_authenticated on public.profile_keys;
create policy profile_keys_select_authenticated
    on public.profile_keys
    for select
    to authenticated
    using (true);

drop policy if exists profile_keys_insert_own on public.profile_keys;
create policy profile_keys_insert_own
    on public.profile_keys
    for insert
    to authenticated
    with check (profile_id = auth.uid());

drop policy if exists profile_keys_delete_own on public.profile_keys;
create policy profile_keys_delete_own
    on public.profile_keys
    for delete
    to authenticated
    using (profile_id = auth.uid());

revoke all on public.profile_keys from anon;
revoke update on public.profile_keys from authenticated;
grant select on public.profile_keys to authenticated;
grant insert (profile_id, public_key) on public.profile_keys to authenticated;
grant delete on public.profile_keys to authenticated;

-- ---------------------------------------------------------------------------
-- 2-3. Столбцы сообщений: версия шифрования и ответ на сообщение.
-- ---------------------------------------------------------------------------

alter table public.messages
    add column if not exists enc_version smallint not null default 0;

alter table public.messages
    add column if not exists reply_to_id uuid
        references public.messages (id) on delete set null;

create index if not exists messages_reply_to_id_idx
    on public.messages (reply_to_id);

-- Шифротекст в base64 длиннее исходного текста (~+35%), поэтому старый лимит
-- 4000 символов заменяем на 12000. Ограничение на длину plaintext остаётся
-- на клиенте (MESSAGE_LIMIT = 4000).
alter table public.messages drop constraint if exists messages_body_length;
alter table public.messages add constraint messages_body_length
    check (char_length(btrim(body)) between 1 and 12000);

alter table public.messages drop constraint if exists messages_enc_version_valid;
alter table public.messages add constraint messages_enc_version_valid
    check (enc_version in (0, 1));

-- Колоночные гранты по образцу 0002: клиент пишет только эти столбцы.
revoke insert, update on public.messages from anon;
revoke insert, update on public.messages from authenticated;
grant insert (id, conversation_id, sender_id, body, enc_version, reply_to_id)
    on public.messages to authenticated;

-- ---------------------------------------------------------------------------
-- 4. Отметка о прочтении по серверному времени.
--
-- last_read_at уже есть в conversation_members (0001). RPC нужен, чтобы
-- отметка ставилась now() сервера, а не часами клиента: иначе «прочитано»
-- сравнивается с messages.created_at некорректно при расхождении часов.
-- ---------------------------------------------------------------------------

create or replace function public.mark_conversation_read(p_conversation_id uuid)
returns timestamptz
language plpgsql
security definer
set search_path = public
as $$
declare
    v_now timestamptz := now();
begin
    if auth.uid() is null then
        raise exception 'Требуется авторизация.' using errcode = '28000';
    end if;

    update public.conversation_members
    set last_read_at = v_now
    where conversation_id = p_conversation_id
      and profile_id = auth.uid();

    return v_now;
end;
$$;

revoke all on function public.mark_conversation_read(uuid) from public;
revoke all on function public.mark_conversation_read(uuid) from anon;
grant execute on function public.mark_conversation_read(uuid) to authenticated;

-- ---------------------------------------------------------------------------
-- 5. Realtime для отметок о прочтении.
--
-- Фильтр по не-PK колонке (conversation_id) в UPDATE-событиях работает только
-- с replica identity full.
-- ---------------------------------------------------------------------------

alter table public.conversation_members replica identity full;

do $$
begin
    if exists (
        select 1 from pg_publication where pubname = 'supabase_realtime'
    ) and not exists (
        select 1
        from pg_publication_tables
        where pubname = 'supabase_realtime'
          and schemaname = 'public'
          and tablename = 'conversation_members'
    ) then
        execute 'alter publication supabase_realtime add table public.conversation_members';
    end if;
end;
$$;

-- Сбрасываем кеш схемы PostgREST, чтобы новые функции/колонки применились сразу.
notify pgrst, 'reload schema';
