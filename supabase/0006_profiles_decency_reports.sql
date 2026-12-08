-- ============================================================================
-- Flock — миграция 0006: чужие профили, жалобы и живая порядочность.
--
-- Как применять: Supabase Dashboard → SQL Editor → выполнить файл целиком
-- после 0005_chat_limits.sql. Повторный запуск безопасен.
--
-- Что делает:
--   1) user_roles — роли модераторов (назначаются вручную через SQL/Dashboard).
--   2) player_reports — жалобы на игроков. Жалоба создаётся только после
--      общего личного диалога или общего лобби.
--   3) decency_events — журнал изменений порядочности. Штраф действует
--      180 дней, затем ежедневная pg_cron-задача возвращает баллы.
--   4) RLS/GRANT: клиент не может читать чужие жалобы, менять баллы или
--      принимать решения по жалобам. Решения — только через RPC модератора.
--
-- Как назначить модератора (после применения миграции):
--   insert into public.user_roles (profile_id, role)
--   select id, 'moderator' from public.profiles where username = 'your_username'
--   on conflict (profile_id, role) do nothing;
--
-- Если pg_cron недоступен, включите его в Supabase → Database → Extensions
-- или запускайте public.refresh_decency_scores() вручную/по внешнему cron.
-- ============================================================================

-- ---------------------------------------------------------------------------
-- 1. Роли модераторов.
-- ---------------------------------------------------------------------------

create table if not exists public.user_roles (
    profile_id uuid not null references public.profiles (id) on delete cascade,
    role text not null,
    created_at timestamptz not null default now(),

    primary key (profile_id, role),
    constraint user_roles_role_check check (role in ('moderator', 'admin'))
);

alter table public.user_roles enable row level security;

drop policy if exists user_roles_select_own on public.user_roles;
create policy user_roles_select_own
    on public.user_roles
    for select
    to authenticated
    using (profile_id = auth.uid());

revoke all on public.user_roles from anon;
revoke all on public.user_roles from authenticated;
grant select on public.user_roles to authenticated;

create or replace function public.is_moderator()
returns boolean
language sql
stable
security definer
set search_path = public
as $$
    select exists (
        select 1
        from public.user_roles as r
        where r.profile_id = auth.uid()
          and r.role in ('moderator', 'admin')
    );
$$;

revoke all on function public.is_moderator() from public;
revoke all on function public.is_moderator() from anon;
grant execute on function public.is_moderator() to authenticated;

-- ---------------------------------------------------------------------------
-- 2. Жалобы на игроков.
--
-- reporter_id обнуляется, если жалобщик удалил аккаунт: подтверждённый штраф
-- не должен исчезать вместе с его автором. target_id удаляется каскадом.
-- ---------------------------------------------------------------------------

create table if not exists public.player_reports (
    id uuid primary key default gen_random_uuid(),
    reporter_id uuid references public.profiles (id) on delete set null,
    target_id uuid not null references public.profiles (id) on delete cascade,
    reason text not null,
    details text,
    status text not null default 'pending',
    severity smallint not null default 1,
    resolution_note text,
    resolved_by uuid references public.profiles (id) on delete set null,
    resolved_at timestamptz,
    created_at timestamptz not null default now(),
    updated_at timestamptz not null default now(),

    constraint player_reports_not_self check (
        reporter_id is null or reporter_id <> target_id
    ),
    constraint player_reports_reason_check check (
        reason in ('insult', 'cheating', 'scam', 'spam', 'inappropriate', 'other')
    ),
    constraint player_reports_details_length check (
        details is null or char_length(details) <= 1000
    ),
    constraint player_reports_status_check check (
        status in ('pending', 'reviewing', 'upheld', 'rejected', 'duplicate')
    ),
    constraint player_reports_severity_range check (severity between 1 and 3),
    constraint player_reports_note_length check (
        resolution_note is null or char_length(resolution_note) <= 1000
    )
);

create index if not exists player_reports_target_status_idx
    on public.player_reports (target_id, status, created_at desc);

create index if not exists player_reports_status_created_idx
    on public.player_reports (status, created_at desc);

create index if not exists player_reports_reporter_created_idx
    on public.player_reports (reporter_id, created_at desc);

-- Одна открытая жалоба на пару «жалобщик → цель». Nullable reporter_id
-- (удалённый аккаунт) в уникальность не входит.
create unique index if not exists player_reports_one_open_per_pair
    on public.player_reports (reporter_id, target_id)
    where status in ('pending', 'reviewing') and reporter_id is not null;

drop trigger if exists player_reports_set_updated_at on public.player_reports;
create trigger player_reports_set_updated_at
    before update on public.player_reports
    for each row execute function public.set_updated_at();

-- Взаимодействие: можно ли жаловаться на игрока.
--
-- Разрешаем только при общем личном диалоге или общем лобби. Владелец лобби
-- может не состоять в lobby_members, поэтому проверяем обе стороны отдельно.
-- Функция объявлена до политики INSERT: выражение политики проверяется сразу.
create or replace function public.can_report_player(p_target_id uuid)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
    select
        auth.uid() is not null
        and p_target_id is not null
        and p_target_id <> auth.uid()
        and (
            exists (
                select 1
                from public.conversation_members as me
                join public.conversation_members as other
                    on other.conversation_id = me.conversation_id
                   and other.profile_id = p_target_id
                join public.conversations as c
                    on c.id = me.conversation_id
                   and c.kind = 'direct'
                where me.profile_id = auth.uid()
            )
            or exists (
                select 1
                from public.lobby_members as me
                join public.lobby_members as other
                    on other.lobby_id = me.lobby_id
                   and other.profile_id = p_target_id
                where me.profile_id = auth.uid()
            )
            or exists (
                select 1
                from public.lobby_members as me
                join public.lobbies as l on l.id = me.lobby_id
                where me.profile_id = auth.uid()
                  and l.owner_id = p_target_id
            )
            or exists (
                select 1
                from public.lobby_members as other
                join public.lobbies as l on l.id = other.lobby_id
                where other.profile_id = p_target_id
                  and l.owner_id = auth.uid()
            )
        );
$$;

revoke all on function public.can_report_player(uuid) from public;
revoke all on function public.can_report_player(uuid) from anon;
grant execute on function public.can_report_player(uuid) to authenticated;

alter table public.player_reports enable row level security;

drop policy if exists player_reports_select_reporter_or_moderator
    on public.player_reports;
create policy player_reports_select_reporter_or_moderator
    on public.player_reports
    for select
    to authenticated
    using (reporter_id = auth.uid() or public.is_moderator());

drop policy if exists player_reports_insert_reporter on public.player_reports;
create policy player_reports_insert_reporter
    on public.player_reports
    for insert
    to authenticated
    with check (
        reporter_id = auth.uid()
        and target_id <> auth.uid()
        and status = 'pending'
        and public.can_report_player(target_id)
    );

-- Обновлять и удалять жалобы напрямую нельзя: только через RPC модератора.
revoke all on public.player_reports from anon;
revoke all on public.player_reports from authenticated;
grant select on public.player_reports to authenticated;
grant insert (reporter_id, target_id, reason, details)
    on public.player_reports to authenticated;

-- ---------------------------------------------------------------------------
-- 3. Журнал порядочности.
--
-- delta отрицательный для штрафа. expires_at = срок действия нарушения;
-- после него баллы возвращаются. report_id уникален: одна жалоба = одно
-- событие, повторное решение обновляет его, отмена — удаляет.
-- ---------------------------------------------------------------------------

create table if not exists public.decency_events (
    id uuid primary key default gen_random_uuid(),
    profile_id uuid not null references public.profiles (id) on delete cascade,
    report_id uuid unique references public.player_reports (id) on delete cascade,
    delta integer not null,
    reason text not null,
    created_at timestamptz not null default now(),
    expires_at timestamptz,

    constraint decency_events_delta_check check (
        delta between -10000 and 10000 and delta <> 0
    )
);

create index if not exists decency_events_profile_idx
    on public.decency_events (profile_id, expires_at);

alter table public.decency_events enable row level security;

drop policy if exists decency_events_select_own_or_moderator
    on public.decency_events;
create policy decency_events_select_own_or_moderator
    on public.decency_events
    for select
    to authenticated
    using (profile_id = auth.uid() or public.is_moderator());

revoke all on public.decency_events from anon;
revoke all on public.decency_events from authenticated;
grant select on public.decency_events to authenticated;

-- ---------------------------------------------------------------------------
-- 4. Пересчёт порядочности.
--
-- Источник истины — decency_events; profiles.decency_score только кеш для
-- фильтров и карточек. Клиент не может писать ни туда, ни туда.
-- ---------------------------------------------------------------------------

create or replace function public.recalc_decency_score(p_profile_id uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
    v_score integer;
begin
    if p_profile_id is null then
        return;
    end if;

    -- Сериализуем параллельные пересчёты одного профиля.
    perform pg_advisory_xact_lock(hashtextextended(p_profile_id::text, 0));

    select 10000 + coalesce(sum(e.delta), 0)
    into v_score
    from public.decency_events as e
    where e.profile_id = p_profile_id
      and (e.expires_at is null or e.expires_at > now());

    v_score := greatest(0, least(10000, v_score));

    update public.profiles
    set decency_score = v_score
    where id = p_profile_id
      and decency_score <> v_score;
end;
$$;

revoke all on function public.recalc_decency_score(uuid) from public;
revoke all on function public.recalc_decency_score(uuid) from anon;
revoke all on function public.recalc_decency_score(uuid) from authenticated;

create or replace function public.handle_decency_event()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
    if tg_op = 'DELETE' then
        perform public.recalc_decency_score(old.profile_id);
        return old;
    end if;

    if tg_op = 'UPDATE' and old.profile_id <> new.profile_id then
        perform public.recalc_decency_score(old.profile_id);
    end if;

    perform public.recalc_decency_score(new.profile_id);
    return new;
end;
$$;

revoke all on function public.handle_decency_event() from public;
revoke all on function public.handle_decency_event() from anon;
revoke all on function public.handle_decency_event() from authenticated;

drop trigger if exists decency_events_recalc on public.decency_events;
create trigger decency_events_recalc
    after insert or update or delete on public.decency_events
    for each row execute function public.handle_decency_event();

-- Ежедневное восстановление: удаляем истёкшие штрафы и выравниваем баллы.
create or replace function public.refresh_decency_scores()
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
    delete from public.decency_events
    where expires_at is not null
      and expires_at <= now();

    with scores as (
        select
            p.id,
            greatest(0, least(10000,
                10000 + coalesce(sum(e.delta) filter (
                    where e.expires_at is null or e.expires_at > now()
                ), 0)
            )) as score
        from public.profiles as p
        left join public.decency_events as e on e.profile_id = p.id
        group by p.id
    )
    update public.profiles as p
    set decency_score = s.score
    from scores as s
    where p.id = s.id
      and p.decency_score <> s.score;
end;
$$;

revoke all on function public.refresh_decency_scores() from public;
revoke all on function public.refresh_decency_scores() from anon;
revoke all on function public.refresh_decency_scores() from authenticated;

-- ---------------------------------------------------------------------------
-- 5. Решение по жалобе применяет/снимает штраф.
-- ---------------------------------------------------------------------------

create or replace function public.set_report_resolution()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
    if tg_op = 'INSERT' then
        if new.status in ('upheld', 'rejected', 'duplicate') then
            new.resolved_at := coalesce(new.resolved_at, now());
            new.resolved_by := coalesce(new.resolved_by, auth.uid());
        else
            new.resolved_at := null;
            new.resolved_by := null;
        end if;

        return new;
    end if;

    if new.status in ('upheld', 'rejected', 'duplicate') then
        -- При смене решения ставим новую дату; при правке комментария или
        -- тяжести уже подтверждённой жалобы дату не сдвигаем.
        if old.status is distinct from new.status or new.resolved_at is null then
            new.resolved_at := now();
        end if;

        if new.resolved_by is null then
            new.resolved_by := auth.uid();
        end if;
    else
        new.resolved_at := null;
        new.resolved_by := null;
    end if;

    return new;
end;
$$;

revoke all on function public.set_report_resolution() from public;
revoke all on function public.set_report_resolution() from anon;
revoke all on function public.set_report_resolution() from authenticated;

drop trigger if exists player_reports_set_resolution on public.player_reports;
create trigger player_reports_set_resolution
    before insert or update on public.player_reports
    for each row execute function public.set_report_resolution();

create or replace function public.apply_report_decision()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
    v_penalty integer;
begin
    if tg_op = 'INSERT' then
        if new.status = 'upheld' then
            v_penalty := case new.severity
                when 1 then 500
                when 2 then 1000
                else 2000
            end;

            insert into public.decency_events (
                profile_id,
                report_id,
                delta,
                reason,
                expires_at
            )
            values (
                new.target_id,
                new.id,
                -v_penalty,
                new.reason,
                now() + interval '180 days'
            )
            on conflict (report_id) do update
            set profile_id = excluded.profile_id,
                delta = excluded.delta,
                reason = excluded.reason,
                expires_at = excluded.expires_at;
        end if;

        return new;
    end if;

    if new.status = 'upheld' then
        -- Создаём/обновляем событие только при первом подтверждении или
        -- смене тяжести: правка комментария не должна продлевать штраф.
        if old.status <> 'upheld' or old.severity <> new.severity then
            v_penalty := case new.severity
                when 1 then 500
                when 2 then 1000
                else 2000
            end;

            insert into public.decency_events (
                profile_id,
                report_id,
                delta,
                reason,
                expires_at
            )
            values (
                new.target_id,
                new.id,
                -v_penalty,
                new.reason,
                now() + interval '180 days'
            )
            on conflict (report_id) do update
            set profile_id = excluded.profile_id,
                delta = excluded.delta,
                reason = excluded.reason,
                expires_at = excluded.expires_at;
        end if;
    elsif old.status = 'upheld' then
        delete from public.decency_events where report_id = new.id;
    end if;

    return new;
end;
$$;

revoke all on function public.apply_report_decision() from public;
revoke all on function public.apply_report_decision() from anon;
revoke all on function public.apply_report_decision() from authenticated;

drop trigger if exists player_reports_apply_decision on public.player_reports;
create trigger player_reports_apply_decision
    after insert or update on public.player_reports
    for each row execute function public.apply_report_decision();

-- ---------------------------------------------------------------------------
-- 6. Защита от спама жалобами.
-- ---------------------------------------------------------------------------

create or replace function public.enforce_report_limits()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
    v_24h integer;
    v_30d integer;
begin
    if new.reporter_id is null then
        return new;
    end if;

    perform pg_advisory_xact_lock(hashtextextended(new.reporter_id::text, 0));

    select count(*) into v_24h
    from public.player_reports
    where reporter_id = new.reporter_id
      and created_at > now() - interval '24 hours';

    if v_24h >= 5 then
        raise exception 'flock:report_rate_limited' using errcode = 'P0001';
    end if;

    select count(*) into v_30d
    from public.player_reports
    where reporter_id = new.reporter_id
      and created_at > now() - interval '30 days';

    if v_30d >= 20 then
        raise exception 'flock:report_rate_limited' using errcode = 'P0001';
    end if;

    return new;
end;
$$;

revoke all on function public.enforce_report_limits() from public;
revoke all on function public.enforce_report_limits() from anon;
revoke all on function public.enforce_report_limits() from authenticated;

drop trigger if exists player_reports_enforce_limits on public.player_reports;
create trigger player_reports_enforce_limits
    before insert on public.player_reports
    for each row execute function public.enforce_report_limits();

-- ---------------------------------------------------------------------------
-- 7. Решение модератора. Единственный клиентский путь изменения жалобы.
-- ---------------------------------------------------------------------------

create or replace function public.resolve_player_report(
    p_report_id uuid,
    p_status text,
    p_severity smallint default 1,
    p_note text default null
)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
    if not public.is_moderator() then
        raise exception 'flock:forbidden' using errcode = '42501';
    end if;

    if p_status not in ('reviewing', 'upheld', 'rejected', 'duplicate') then
        raise exception 'flock:invalid_status' using errcode = '22023';
    end if;

    if p_severity is null or p_severity not between 1 and 3 then
        raise exception 'flock:invalid_severity' using errcode = '22023';
    end if;

    if p_note is not null and char_length(p_note) > 1000 then
        raise exception 'flock:note_too_long' using errcode = '22001';
    end if;

    update public.player_reports
    set status = p_status,
        severity = p_severity,
        resolution_note = nullif(btrim(coalesce(p_note, '')), ''),
        resolved_by = auth.uid()
    where id = p_report_id;

    if not found then
        raise exception 'flock:report_not_found' using errcode = 'P0002';
    end if;
end;
$$;

revoke all on function public.resolve_player_report(uuid, text, smallint, text)
    from public;
revoke all on function public.resolve_player_report(uuid, text, smallint, text)
    from anon;
grant execute on function public.resolve_player_report(uuid, text, smallint, text)
    to authenticated;

-- ---------------------------------------------------------------------------
-- 8. Чужие игры и привязки видны авторизованным игрокам.
--
-- Политики на запись (own) не меняем: редактировать по-прежнему можно только
-- свои строки.
-- ---------------------------------------------------------------------------

drop policy if exists profile_games_select_own on public.profile_games;
drop policy if exists profile_games_select_authenticated on public.profile_games;
create policy profile_games_select_authenticated
    on public.profile_games
    for select
    to authenticated
    using (true);

drop policy if exists linked_accounts_select_own on public.linked_accounts;
drop policy if exists linked_accounts_select_authenticated on public.linked_accounts;
create policy linked_accounts_select_authenticated
    on public.linked_accounts
    for select
    to authenticated
    using (true);

-- ---------------------------------------------------------------------------
-- 9. Ежедневное восстановление через pg_cron.
--
-- На Supabase расширение обычно уже доступно. Если create extension запрещён,
-- включаем pg_cron в Dashboard → Database → Extensions и запускаем миграцию
-- повторно: блок идемпотентен.
-- ---------------------------------------------------------------------------

do $$
begin
    if not exists (select 1 from pg_extension where extname = 'pg_cron') then
        execute 'create extension pg_cron';
    end if;
exception when others then
    raise notice 'flock: pg_cron не включён, восстановление нужно запускать вручную: %', sqlerrm;
end;
$$;

do $$
declare
    v_job record;
begin
    if exists (select 1 from pg_extension where extname = 'pg_cron') then
        for v_job in
            select jobid from cron.job where jobname = 'flock-decency-recovery'
        loop
            perform cron.unschedule(v_job.jobid);
        end loop;

        perform cron.schedule(
            'flock-decency-recovery',
            '0 3 * * *',
            'select public.refresh_decency_scores();'
        );
    end if;
exception when others then
    raise notice 'flock: не удалось запланировать восстановление порядочности: %', sqlerrm;
end;
$$;

-- Сбрасываем кеш схемы PostgREST, чтобы новые таблицы/функции применились сразу.
notify pgrst, 'reload schema';
