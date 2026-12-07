-- ============================================================================
-- Flock — миграция данных 0003: добавление игры Roblox.
--
-- Как применять: Supabase Dashboard → SQL Editor → выполнить файл целиком.
-- Повторный запуск безопасен: строка обновляется по уникальному slug.
--
-- logo_url указывает на существующую иконку из репозитория (img/), поэтому
-- путь относительный: HTML-страницы лежат в html/, значит нужен ../img/...
-- ============================================================================

insert into public.games (slug, name, logo_url, sort_order, is_active)
values
    ('roblox', 'Roblox', '../img/roblox.svg', 130, true)
on conflict (slug) do update
set
    name = excluded.name,
    logo_url = excluded.logo_url,
    sort_order = excluded.sort_order,
    is_active = excluded.is_active;
