-- ============================================================================
-- Flock — миграция 0005: ограничения длины сообщений и защита от спама.
--
-- Как применять: Supabase Dashboard → SQL Editor → выполнить файл целиком
-- после 0004_e2e_receipts_replies.sql. Повторный запуск безопасен.
--
-- Что делает:
--   1) Поднимает лимит длины тела сообщения до 40000 символов: E2E-конверт
--      e2e1:<iv>:<ciphertext> длиннее исходного текста (~+35% для base64),
--      а 4000 символов с эмодзи (4 байта на символ) дают ~21 350 символов
--      шифротекста.
--   2) Добавляет индекс под подсчёт лимита по отправителю.
--   3) Ставит BEFORE INSERT триггер, который:
--      - ограничивает открытый текст 4000 символами, а конверт — 40000;
--      - не пропускает пустые (из пробелов/переводов строк) сообщения;
--      - требует, чтобы reply_to_id принадлежал тому же диалогу;
--      - не даёт отправить больше 8 сообщений за 10 секунд и 40 за минуту.
--
-- Лимиты продублированы в js/pages/chat.js (RATE), чтобы UI показывал
-- кулдаун, но источник истины — этот триггер: RLS/GRANT его не обходят.
-- ============================================================================

-- ---------------------------------------------------------------------------
-- 1. Длина тела сообщения.
-- ---------------------------------------------------------------------------

alter table public.messages drop constraint if exists messages_body_length;
alter table public.messages add constraint messages_body_length
    check (char_length(btrim(body)) between 1 and 40000);

-- ---------------------------------------------------------------------------
-- 2. Индекс для подсчёта сообщений отправителя за окно времени.
-- ---------------------------------------------------------------------------

create index if not exists messages_sender_created_idx
    on public.messages (sender_id, created_at desc);

-- ---------------------------------------------------------------------------
-- 3. Триггер лимитов.
--
-- security definer + search_path: триггер читает messages, не завися от RLS
-- вызывающего. Advisory lock сериализует параллельные вставки одного
-- отправителя, иначе несколько одновременных запросов могли бы пройти
-- проверку до того, как предыдущие попадут в подсчёт.
-- ---------------------------------------------------------------------------

create or replace function public.enforce_message_limits()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
    v_10s integer;
    v_1m  integer;
begin
    -- Длина: открытый текст и E2E-конверт считаются по-разному.
    if new.enc_version = 0 and char_length(btrim(new.body)) > 4000 then
        raise exception 'flock:message_too_long' using errcode = 'P0001';
    end if;

    if new.enc_version = 1 and char_length(new.body) > 40000 then
        raise exception 'flock:message_too_long' using errcode = 'P0001';
    end if;

    -- enc_version = 1 означает конверт e2e1:..., а не произвольный текст:
    -- иначе через «шифрованное» поле можно было бы хранить 40000 символов
    -- открытого текста в обход лимита для обычных сообщений.
    if new.enc_version = 1 and new.body not like 'e2e1:%' then
        raise exception 'flock:invalid_envelope' using errcode = 'P0001';
    end if;

    -- Пустые сообщения: btrim по умолчанию убирает только пробелы.
    if new.enc_version = 0 and btrim(new.body, E' \t\r\n') = '' then
        raise exception 'flock:message_empty' using errcode = 'P0001';
    end if;

    -- Ответ только на сообщение из этого же диалога.
    if new.reply_to_id is not null and not exists (
        select 1
        from public.messages as m
        where m.id = new.reply_to_id
          and m.conversation_id = new.conversation_id
    ) then
        raise exception 'flock:invalid_reply' using errcode = 'P0001';
    end if;

    perform pg_advisory_xact_lock(hashtextextended(new.sender_id::text, 0));

    select count(*) into v_10s
    from public.messages
    where sender_id = new.sender_id
      and created_at > clock_timestamp() - interval '10 seconds';

    if v_10s >= 8 then
        raise exception 'flock:rate_limited' using errcode = 'P0001';
    end if;

    select count(*) into v_1m
    from public.messages
    where sender_id = new.sender_id
      and created_at > clock_timestamp() - interval '1 minute';

    if v_1m >= 40 then
        raise exception 'flock:rate_limited' using errcode = 'P0001';
    end if;

    return new;
end;
$$;

-- Триггерную функцию не нужно вызывать через PostgREST.
revoke all on function public.enforce_message_limits() from public;
revoke all on function public.enforce_message_limits() from anon;
revoke all on function public.enforce_message_limits() from authenticated;

drop trigger if exists messages_enforce_limits on public.messages;
create trigger messages_enforce_limits
    before insert on public.messages
    for each row
    execute function public.enforce_message_limits();

-- Сбрасываем кеш схемы PostgREST.
notify pgrst, 'reload schema';
