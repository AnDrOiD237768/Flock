import { supabase, isSupabaseConfigured } from './supabase.js';

function notConfiguredError() {
    return new Error('Supabase не настроен. Заполните js/config.js.');
}

export async function getSession() {
    if (!isSupabaseConfigured()) return null;

    try {
        const { data, error } = await supabase.auth.getSession();
        if (error) {
            console.error('[auth] getSession:', error);
            return null;
        }
        return data.session ?? null;
    } catch (error) {
        console.error('[auth] getSession:', error);
        return null;
    }
}

export async function getUser() {
    const session = await getSession();
    return session?.user ?? null;
}

export function onAuthStateChange(callback) {
    if (!isSupabaseConfigured()) return () => {};

    const { data } = supabase.auth.onAuthStateChange((event, session) => {
        callback(session ?? null, event);
    });

    return () => data.subscription.unsubscribe();
}

export async function signIn({ email, password }) {
    if (!isSupabaseConfigured()) {
        return { data: null, error: notConfiguredError() };
    }

    return supabase.auth.signInWithPassword({ email, password });
}

export async function signUp({ email, password, username, displayName }) {
    if (!isSupabaseConfigured()) {
        return { data: null, error: notConfiguredError() };
    }

    return supabase.auth.signUp({
        email,
        password,
        options: {
            data: {
                username,
                display_name: displayName ?? username,
            },
        },
    });
}

export async function signOut() {
    if (!isSupabaseConfigured()) {
        return { error: null };
    }

    const { error } = await supabase.auth.signOut();
    return { error };
}
