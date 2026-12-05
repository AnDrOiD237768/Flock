import '../bootstrap.js';
import { getConfigError, isSupabaseConfigured } from '../supabase.js';
import { signIn, signUp, translateAuthError, validateAuthForm } from '../auth.js';
import { getNextParam, requireGuest, safeNextPath } from '../lib/guards.js';
import { toast } from '../lib/dom.js';

const elements = {
    form: document.getElementById('authForm'),
    title: document.getElementById('authTitle'),
    usernameField: document.getElementById('usernameField'),
    username: document.getElementById('authUsername'),
    email: document.getElementById('authEmail'),
    password: document.getElementById('authPassword'),
    confirmField: document.getElementById('confirmPasswordField'),
    confirm: document.getElementById('authPasswordConfirm'),
    message: document.getElementById('authMessage'),
    switchText: document.getElementById('authSwitchText'),
    switchButton: document.getElementById('authSwitchButton'),
    submit: document.getElementById('authSubmit'),
};

let mode = 'register';
let busy = false;

function showMessage(text, type = 'error') {
    if (!elements.message) return;

    elements.message.textContent = text;
    elements.message.classList.toggle('is-error', type === 'error');
    elements.message.classList.toggle('is-info', type === 'info');
    elements.message.hidden = false;
}

function clearMessage() {
    if (!elements.message) return;

    elements.message.textContent = '';
    elements.message.classList.remove('is-error', 'is-info');
    elements.message.hidden = true;
}

function updateSubmitLabel() {
    if (!elements.submit) return;

    if (busy) {
        elements.submit.textContent = mode === 'login' ? 'Входим…' : 'Создаём аккаунт…';
        return;
    }

    elements.submit.textContent = mode === 'login' ? 'Войти' : 'Зарегистрироваться';
}

function showConfigError() {
    if (isSupabaseConfigured()) return false;
    showMessage(getConfigError() ?? 'Supabase не настроен. Заполните js/config.js.');
    return true;
}

function applyMode(nextMode) {
    mode = nextMode === 'login' ? 'login' : 'register';
    const isRegister = mode === 'register';

    if (elements.title) {
        elements.title.textContent = isRegister ? 'Регистрация' : 'Вход';
    }

    if (elements.usernameField) elements.usernameField.hidden = !isRegister;
    if (elements.username) {
        elements.username.required = isRegister;
        elements.username.disabled = !isRegister;
    }

    if (elements.confirmField) elements.confirmField.hidden = !isRegister;
    if (elements.confirm) {
        elements.confirm.required = isRegister;
        elements.confirm.disabled = !isRegister;
        elements.confirm.value = '';
    }

    if (elements.password) {
        elements.password.autocomplete = isRegister ? 'new-password' : 'current-password';
    }

    if (elements.switchText) {
        elements.switchText.textContent = isRegister ? 'Уже есть аккаунт?' : 'Нет аккаунта?';
    }
    if (elements.switchButton) {
        elements.switchButton.textContent = isRegister ? 'Войти' : 'Зарегистрироваться';
    }

    updateSubmitLabel();
    clearMessage();
    showConfigError();
}

function setBusy(value) {
    busy = value;

    if (elements.submit) elements.submit.disabled = value;
    if (elements.switchButton) elements.switchButton.disabled = value;

    updateSubmitLabel();
}

function redirectAfterAuth() {
    const target = safeNextPath(getNextParam(), 'accountPage.html');
    window.location.replace(target);
}

function getInitialMode() {
    const requested = new URLSearchParams(window.location.search).get('mode');
    return requested === 'login' ? 'login' : 'register';
}

async function handleSubmit(event) {
    event.preventDefault();
    if (busy) return;

    clearMessage();

    if (showConfigError()) return;

    const email = elements.email?.value.trim() ?? '';
    const password = elements.password?.value ?? '';
    const username = elements.username?.value.trim() ?? '';
    const confirmPassword = elements.confirm?.value ?? '';

    const errors = validateAuthForm({ mode, username, email, password, confirmPassword });
    if (errors.length > 0) {
        showMessage(errors[0]);
        return;
    }

    setBusy(true);

    try {
        if (mode === 'login') {
            const { data, error } = await signIn({ email, password });

            if (error) {
                showMessage(translateAuthError(error));
                return;
            }

            if (!data?.session) {
                showMessage('Не удалось создать сессию. Попробуйте войти ещё раз.');
                return;
            }

            toast('Вы вошли в аккаунт.', { type: 'info', duration: 1500 });
            redirectAfterAuth();
            return;
        }

        const { data, error } = await signUp({
            email,
            password,
            username,
            displayName: username,
        });

        if (error) {
            showMessage(translateAuthError(error));
            return;
        }

        if (data?.session) {
            toast('Аккаунт создан. Добро пожаловать!', { type: 'info', duration: 1500 });
            redirectAfterAuth();
            return;
        }

        // Supabase намеренно не сообщает о существующей почте: у такого
        // пользователя возвращается пустой список identities.
        if (data?.user && Array.isArray(data.user.identities) && data.user.identities.length === 0) {
            showMessage('Аккаунт с такой почтой уже существует. Войдите в него.');
            return;
        }

        applyMode('login');
        showMessage(
            'Аккаунт создан. Мы отправили письмо для подтверждения почты — перейдите по ссылке из письма, затем войдите.',
            'info',
        );
    } catch (error) {
        console.error('[auth-page] Не удалось выполнить вход/регистрацию:', error);
        showMessage(translateAuthError(error));
    } finally {
        setBusy(false);
    }
}

function init() {
    if (!elements.form) return;

    applyMode(getInitialMode());

    elements.form.addEventListener('submit', handleSubmit);

    elements.switchButton?.addEventListener('click', () => {
        if (busy) return;
        applyMode(mode === 'register' ? 'login' : 'register');
        elements.email?.focus();
    });

    // Если пользователь уже авторизован — не показываем форму входа.
    requireGuest(safeNextPath(getNextParam(), 'accountPage.html'));
}

init();
