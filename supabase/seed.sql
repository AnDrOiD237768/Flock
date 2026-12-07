-- ============================================================================
-- Flock — начальное заполнение справочника игр.
--
-- Выполнять после supabase/0001_init.sql в Supabase Dashboard → SQL Editor.
-- logo_url указывает на существующие иконки из репозитория (img/), поэтому
-- путь относительный: HTML-страницы лежат в html/, значит нужен ../img/...
-- Для игр без готовой иконки в img/ logo_url = null.
-- ============================================================================

insert into public.games (slug, name, logo_url, sort_order, is_active)
values
    ('dota2',       'Dota 2',                '../img/dotaLogo.svg',       10, true),
    ('cs2',         'Counter-Strike 2',      '../img/cs2Logo.webp',       20, true),
    ('valorant',    'VALORANT',              '../img/valorantLogo.svg',   30, true),
    ('fortnite',    'Fortnite',              '../img/fortniteLogo.svg',   40, true),
    ('lol',         'League of Legends',     '../img/LolLogo.svg',        50, true),
    ('apex',        'Apex Legends',          null,                        60, true),
    ('overwatch2',  'Overwatch 2',           null,                        70, true),
    ('r6siege',     'Rainbow Six Siege',     null,                        80, true),
    ('rocket-league', 'Rocket League',       null,                        90, true),
    ('pubg',        'PUBG: BATTLEGROUNDS',   null,                       100, true),
    ('minecraft',   'Minecraft',             null,                       110, true),
    ('gta-online',  'GTA Online',            null,                       120, true),
    ('roblox',      'Roblox',                '../img/roblox.svg',        130, true)
on conflict (slug) do update
set
    name = excluded.name,
    logo_url = excluded.logo_url,
    sort_order = excluded.sort_order,
    is_active = excluded.is_active;
