-- ============================================================================
-- Flock — миграция безопасности 0002 (поверх 0001_init.sql).
--
-- Как применять: Supabase Dashboard → SQL Editor → выполнить файл целиком
-- после 0001_init.sql. Повторный запуск безопасен.
--
-- Закрывает:
--   K-1  — conversation_members: обновлять можно только last_read_at;
--   K-2  — direct-диалог не может иметь больше двух участников;
--   K-3  — бакет avatars: лимит 5 МБ и только png/jpeg/webp/gif;
--   M-9  — отключён публичный листинг бакета avatars;
--   M-1  — profiles: защита decency_score/created_at/updated_at;
--   M-2  — linked_accounts: защита verified_at/created_at;
--   M-3  — friend_requests: защита requester_id/addressee_id/responded_at.
--
-- Клиент использует только publishable/anon key. RLS остаётся границей
-- безопасности, а GRANT/REVOKE ниже дополнительно сужают доступные колонки.
-- ============================================================================

-- ---------------------------------------------------------------------------
-- K-2: ограничение состава direct-диалога.
--
-- Добавлять участника можно, только если после вставки в диалоге будет
-- не больше двух человек. Для lobby-чатов правило не меняется: добавлять
-- можно только участников соответствующего лобби.
-- ---------------------------------------------------------------------------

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

revoke all on function public.can_add_conversation_member(uuid, uuid) from public;
revoke all on function public.can_add_conversation_member(uuid, uuid) from anon;
grant execute on function public.can_add_conversation_member(uuid, uuid) to authenticated;

-- ---------------------------------------------------------------------------
-- K-1 + M-1/M-2/M-3: колоночные права.
--
-- Supabase по умолчанию выдаёт anon/authenticated полный набор прав на
-- таблицы public, поэтому сначала снимаем табличные INSERT/UPDATE, затем
-- выдаём права только на те колонки, которые реально использует фронтенд.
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
-- K-3 + M-9: бакет avatars.
--
-- file_size_limit и allowed_mime_types проверяет Storage API. Bucket остаётся
-- public = true, поэтому прямые ссылки /storage/v1/object/public/avatars/...
-- работают без policy avatars_public_read. Сама policy разрешала листинг
-- всех файлов бакета, поэтому удаляем её.
--
-- M-9 fix: SELECT только в собственной папке. Он нужен Storage API для
-- upsert-загрузки (проверка существования объекта), но не открывает
-- анонимный листинг бакета.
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

drop policy if exists avatars_public_read on storage.objects;

drop policy if exists avatars_select_own on storage.objects;
create policy avatars_select_own
    on storage.objects
    for select
    to authenticated
    using (
        bucket_id = 'avatars'
        and (storage.foldername(name))[1] = auth.uid()::text
    );

-- Сбрасываем кеш схемы PostgREST, чтобы новые права применились сразу.
notify pgrst, 'reload schema';
