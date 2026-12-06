import { createClient } from 'https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2/+esm';

// Публичная конфигурация проекта. Здесь только publishable/anon key —
// он предназначен для браузера, доступ ограничен RLS-политиками.
// Значения используются как резервные, когда js/config.js отсутствует
// (файл добавлен в .gitignore и не попадает на статический хостинг).
const DEFAULT_SUPABASE_URL = 'https://uhllocxlrvptijlkeihf.supabase.co';
const DEFAULT_SUPABASE_ANON_KEY = 'sb_publishable_XUVlIf8kNg6Vrrj8fpEyaA_1GQzpgQ9';

const CONFIG_HINT = 'Скопируйте js/config.example.js в js/config.js и заполните SUPABASE_URL и SUPABASE_ANON_KEY.';

let supabase = null;
let configError = null;

async function resolveConfig() {
    try {
        const config = await import('./config.js');
        const url = String(config.SUPABASE_URL ?? '').trim();
        const anonKey = String(config.SUPABASE_ANON_KEY ?? '').trim();

        if (url && anonKey) {
            return { url, anonKey, source: 'js/config.js' };
        }

        console.warn('[supabase] js/config.js найден, но SUPABASE_URL или SUPABASE_ANON_KEY пусты — используются значения по умолчанию.');
    } catch (error) {
        console.info('[supabase] js/config.js не найден — используются значения по умолчанию.');
    }

    return { url: DEFAULT_SUPABASE_URL, anonKey: DEFAULT_SUPABASE_ANON_KEY, source: 'defaults' };
}

const { url, anonKey, source } = await resolveConfig();

if (!url || !anonKey) {
    configError = `Supabase не настроен. ${CONFIG_HINT}`;
} else {
    supabase = createClient(url, anonKey, {
        auth: {
            persistSession: true,
            autoRefreshToken: true,
            detectSessionInUrl: true,
        },
    });

    if (source === 'defaults') {
        console.info('[supabase] Клиент создан на резервных значениях (js/config.js отсутствует).');
    }
}

if (configError) {
    console.warn('[supabase]', configError);
}

export { supabase };

export function isSupabaseConfigured() {
    return supabase !== null;
}

export function getConfigError() {
    return configError;
}
