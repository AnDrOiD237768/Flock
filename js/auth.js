import { supabase, isSupabaseConfigured } from './supabase.js';

// Ограничения совпадают с constraint profiles_username_format в 0001_init.sql.
export const USERNAME_PATTERN = /^[A-Za-z0-9_]{3,24}$/;
export const MIN_PASSWORD_LENGTH = 6;

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

function notConfiguredError() {
    return new Error('Supabase не настроен. Заполните js/config.js.');
}

// Возвращает абсолютный URL страницы входа относительно текущей страницы.
// Так редирект после подтверждения email сохраняет подпапку GitHub Pages
// (/Flock/html/loginPage.html) и работает локально.
// Без window (не-браузерное окружение) возвращает undefined, и Supabase
// использует Site URL из настроек проекта.
function getEmailRedirectTo() {
    if (typeof window === 'undefined' || !window.location?.href) {
        return undefined;
    }

    try {
        return new URL('./loginPage.html', window.location.href).href;
    } catch (error) {
        console.warn('[auth] Не удалось определить emailRedirectTo:', error);
        return undefined;
    }
}

export function normalizeUsername(value) {
    return String(value ?? '').trim();
}

// Возвращает список сообщений об ошибках на русском языке.
export function validateAuthForm({
    mode = 'register',
    username = '',
    email = '',
    password = '',
    confirmPassword = '',
} = {}) {
    const errors = [];
    const cleanEmail = String(email ?? '').trim();

    if (!cleanEmail) {
        errors.push('Введите электронную почту.');
    } else if (!EMAIL_PATTERN.test(cleanEmail)) {
        errors.push('Введите корректный адрес электронной почты.');
    }

    if (!password) {
        errors.push('Введите пароль.');
    } else if (mode === 'register' && password.length < MIN_PASSWORD_LENGTH) {
        errors.push(`Пароль должен содержать не менее ${MIN_PASSWORD_LENGTH} символов.`);
    }

    if (mode === 'register') {
        const cleanUsername = normalizeUsername(username);

        if (!cleanUsername) {
            errors.push('Введите ник.');
        } else if (!USERNAME_PATTERN.test(cleanUsername)) {
            errors.push('Ник: от 3 до 24 символов, только латиница, цифры и подчёркивание.');
        }

        if (password && password !== confirmPassword) {
            errors.push('Пароли не совпадают.');
        }
    }

    return errors;
}

const AUTH_ERROR_RULES = [
    {
        test: /invalid login credentials/i,
        message: 'Неверная почта или пароль. Проверьте данные и попробуйте снова.',
    },
    {
        test: /email not confirmed/i,
        message: 'Почта ещё не подтверждена. Перейдите по ссылке из письма, затем войдите.',
    },
    {
        test: /user already registered/i,
        message: 'Аккаунт с такой почтой уже существует. Войдите в него.',
    },
    {
        test: /password should be at least/i,
        message: `Пароль должен содержать не менее ${MIN_PASSWORD_LENGTH} символов.`,
    },
    {
        test: /weak password|password is too weak/i,
        message: 'Пароль слишком простой. Используйте минимум 6 символов, буквы и цифры.',
    },
    {
        test: /invalid email|unable to validate email/i,
        message: 'Введите корректный адрес электронной почты.',
    },
    {
        test: /rate limit|too many requests/i,
        message: 'Слишком много попыток. Подождите немного и повторите.',
    },
    {
        test: /signups? (not allowed|disabled)|signup is disabled/i,
        message: 'Регистрация временно недоступна. Попробуйте позже.',
    },
    {
        test: /database error saving new user|duplicate key|profiles_username_key/i,
        message: 'Не удалось создать профиль: возможно, этот ник уже занят. Выберите другой.',
    },
    {
        test: /failed to fetch|networkerror|network request failed|load failed/i,
        message: 'Нет связи с сервером. Проверьте интернет и повторите попытку.',
    },
    {
        test: /jwt|refresh token|session/i,
        message: 'Сессия истекла. Войдите заново.',
    },
];

export function translateAuthError(error) {
    if (!error) {
        return 'Неизвестная ошибка. Попробуйте ещё раз.';
    }

    const message = String(error.message ?? error.error_description ?? error ?? '').trim();

    if (!message) {
        return 'Не удалось выполнить действие. Попробуйте ещё раз.';
    }

    const rule = AUTH_ERROR_RULES.find(({ test }) => test.test(message));
    if (rule) return rule.message;

    // Уже локализованные сообщения (например, «Supabase не настроен») показываем как есть.
    if (/[А-Яа-яЁё]/.test(message)) return message;

    return `Не удалось выполнить действие: ${message}`;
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

export async function signIn({ email, password } = {}) {
    if (!isSupabaseConfigured()) {
        return { data: null, error: notConfiguredError() };
    }

    return supabase.auth.signInWithPassword({
        email: String(email ?? '').trim(),
        password,
    });
}

export async function signUp({ email, password, username, displayName } = {}) {
    if (!isSupabaseConfigured()) {
        return { data: null, error: notConfiguredError() };
    }

    const cleanUsername = normalizeUsername(username);
    if (!USERNAME_PATTERN.test(cleanUsername)) {
        return {
            data: null,
            error: new Error('Ник: от 3 до 24 символов, только латиница, цифры и подчёркивание.'),
        };
    }

    // Триггер handle_new_user в 0001_init.sql читает username и display_name
    // из raw_user_meta_data и сам создаёт строку в public.profiles.
    const metadata = { username: cleanUsername };
    const cleanDisplayName = String(displayName ?? '').trim();
    if (cleanDisplayName) {
        metadata.display_name = cleanDisplayName.slice(0, 48);
    }

    const emailRedirectTo = getEmailRedirectTo();

    return supabase.auth.signUp({
        email: String(email ?? '').trim(),
        password,
        options: {
            data: metadata,
            ...(emailRedirectTo ? { emailRedirectTo } : {}),
        },
    });
}

export async function signOut() {
    if (!isSupabaseConfigured()) {
        return { error: null };
    }

    const { error } = await supabase.auth.signOut();

    if (error) {
        // Даже если сервер недоступен, стираем локальную сессию, чтобы шапка
        // не продолжала показывать пользователя как авторизованного.
        try {
            await supabase.auth.signOut({ scope: 'local' });
        } catch (localError) {
            console.error('[auth] Не удалось очистить локальную сессию:', localError);
        }
    }

    return { error };
}
