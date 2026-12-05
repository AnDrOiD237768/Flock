import { createClient } from 'https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2/+esm';

const CONFIG_HINT = 'Скопируйте js/config.example.js в js/config.js и заполните SUPABASE_URL и SUPABASE_ANON_KEY.';

let supabase = null;
let configError = null;

try {
    const config = await import('./config.js');
    const url = String(config.SUPABASE_URL ?? '').trim();
    const anonKey = String(config.SUPABASE_ANON_KEY ?? '').trim();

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
    }
} catch (error) {
    configError = `Не удалось загрузить js/config.js. ${CONFIG_HINT}`;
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
