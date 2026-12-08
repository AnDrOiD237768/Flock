import '../bootstrap.js';
import { guardAuthenticatedPage } from '../lib/guards.js';
import { supabase, isSupabaseConfigured } from '../supabase.js';
import { toast, isSafeImageUrl } from '../lib/dom.js';

const DEFAULT_AVATAR = '../img/playerAvatar.svg';
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MAX_REPORT_DETAILS = 1000;

const REPORT_REASONS = new Set([
    'insult',
    'cheating',
    'scam',
    'spam',
    'inappropriate',
    'other',
]);

const PROVIDERS = {
    steam: { name: 'Steam', logo: '../img/steamLogo.svg' },
    epic: { name: 'Epic Games', logo: '../img/EGLogo.svg' },
};
const PROVIDER_ORDER = ['steam', 'epic'];

const elements = {
    loading: document.getElementById('playerLoading'),
    error: document.getElementById('playerError'),
    errorText: document.getElementById('playerErrorText'),
    content: document.getElementById('playerContent'),

    avatar: document.getElementById('playerAvatar'),
    nickname: document.getElementById('playerNickname'),
    username: document.getElementById('playerUsername'),
    bio: document.getElementById('playerBio'),
    decency: document.getElementById('playerDecency'),
    decencyLabel: document.getElementById('playerDecencyLabel'),
    decencyNote: document.getElementById('playerDecencyNote'),

    actions: document.getElementById('playerActions'),
    write: document.getElementById('playerWrite'),
    friend: document.getElementById('playerFriend'),
    report: document.getElementById('playerReport'),
    edit: document.getElementById('playerEdit'),
    reportHint: document.getElementById('playerReportHint'),

    games: document.getElementById('playerGames'),
    gamesEmpty: document.getElementById('playerGamesEmpty'),
    gameTemplate: document.getElementById('playerGameTemplate'),

    linked: document.getElementById('playerLinked'),
    linkedEmpty: document.getElementById('playerLinkedEmpty'),
    linkedTemplate: document.getElementById('playerLinkedTemplate'),

    reportDialog: document.getElementById('reportDialog'),
    reportForm: document.getElementById('reportForm'),
    reportReason: document.getElementById('reportReason'),
    reportDetails: document.getElementById('reportDetails'),
    reportMessage: document.getElementById('reportMessage'),
    reportSubmit: document.getElementById('reportSubmit'),
};

const state = {
    user: null,
    profileId: null,
    profile: null,
    games: [],
    linked: [],
    relation: null,
    canReport: false,
    openReport: null,
};

function formatDecency(value) {
    const score = Number(value);
    if (!Number.isFinite(score)) return '0';

    return String(Math.trunc(score)).replace(/\B(?=(\d{3})+(?!\d))/g, '.');
}

function decencyLabel(value) {
    const score = Number(value);
    if (!Number.isFinite(score)) return '';

    if (score >= 9000) return 'высокая';
    if (score >= 7000) return 'хорошая';
    if (score >= 4000) return 'средняя';
    if (score > 0) return 'низкая';

    return 'критическая';
}

function profileName(profile) {
    return String(profile?.display_name ?? '').trim()
        || String(profile?.username ?? '').trim()
        || 'Игрок';
}

function setAvatar(img, url) {
    if (!img) return;

    const source = isSafeImageUrl(url) ? String(url).trim() : DEFAULT_AVATAR;
    img.onerror = () => {
        img.onerror = null;
        img.src = DEFAULT_AVATAR;
    };
    img.src = source;
}

function setGameLogo(img, placeholder, name, logoUrl) {
    if (!img || !placeholder) return;

    const initial = String(name ?? '').trim().charAt(0).toUpperCase() || '?';
    img.onerror = null;

    if (isSafeImageUrl(logoUrl)) {
        img.onerror = () => {
            img.onerror = null;
            img.hidden = true;
            placeholder.hidden = false;
            placeholder.textContent = initial;
        };
        img.src = String(logoUrl).trim();
        img.alt = String(name ?? '');
        img.hidden = false;
        placeholder.hidden = true;
        return;
    }

    img.removeAttribute('src');
    img.alt = '';
    img.hidden = true;
    placeholder.hidden = false;
    placeholder.textContent = initial;
}

function showMessage(node, text) {
    if (!node) return;
    node.textContent = text;
    node.hidden = false;
}

function clearMessage(node) {
    if (!node) return;
    node.textContent = '';
    node.hidden = true;
}

function setButtonBusy(button, busy, busyText, idleText) {
    if (!button) return;

    button.disabled = busy;
    button.textContent = busy ? busyText : idleText;
}

function actionError(error, fallback) {
    if (error instanceof Error && /[А-Яа-яЁё]/.test(error.message)) {
        return error.message;
    }

    return fallback;
}

function showError(text) {
    if (elements.loading) elements.loading.hidden = true;
    if (elements.content) elements.content.hidden = true;
    if (elements.error) elements.error.hidden = false;
    if (elements.errorText) elements.errorText.textContent = text;
}

function parseProfileId() {
    const value = new URLSearchParams(window.location.search).get('id');
    return value && UUID_PATTERN.test(value) ? value : null;
}

async function fetchProfile() {
    const { data, error } = await supabase
        .from('profiles')
        .select('id, username, display_name, avatar_url, bio, decency_score')
        .eq('id', state.profileId)
        .maybeSingle();

    if (error) throw error;
    return data ?? null;
}

async function loadGames() {
    const { data, error } = await supabase
        .from('profile_games')
        .select('game_id, in_game_nick, rank, role, is_favorite, game:games!profile_games_game_id_fkey(id, name, logo_url, slug)')
        .eq('profile_id', state.profileId);

    if (error) throw error;

    state.games = (data ?? [])
        .filter((row) => row.game)
        .sort((a, b) => {
            const favoriteA = a.is_favorite ? 1 : 0;
            const favoriteB = b.is_favorite ? 1 : 0;
            if (favoriteA !== favoriteB) return favoriteB - favoriteA;

            return String(a.game?.name ?? '').localeCompare(String(b.game?.name ?? ''), 'ru');
        });
}

async function loadLinkedAccounts() {
    const { data, error } = await supabase
        .from('linked_accounts')
        .select('provider, external_id, display_name, verified_at, created_at')
        .eq('profile_id', state.profileId)
        .order('created_at', { ascending: true });

    if (error) throw error;

    state.linked = (data ?? [])
        .filter((row) => PROVIDERS[row.provider])
        .sort((a, b) => {
            return PROVIDER_ORDER.indexOf(a.provider) - PROVIDER_ORDER.indexOf(b.provider);
        });
}

async function loadRelation() {
    const me = state.user.id;
    const target = state.profileId;

    const { data, error } = await supabase
        .from('friend_requests')
        .select('id, status, requester_id, addressee_id')
        .or(
            `and(requester_id.eq.${me},addressee_id.eq.${target}),`
            + `and(requester_id.eq.${target},addressee_id.eq.${me})`,
        );

    if (error) throw error;

    // Теоретически между двумя игроками может быть две встречные заявки.
    // Для кнопки достаточно любой: приоритет — принятая, затем ожидающая.
    const rows = data ?? [];
    state.relation = rows.find((row) => row.status === 'accepted')
        ?? rows.find((row) => row.status === 'pending')
        ?? rows[0]
        ?? null;
}

async function loadReportState() {
    const { data, error } = await supabase
        .from('player_reports')
        .select('id, status, created_at')
        .eq('reporter_id', state.user.id)
        .eq('target_id', state.profileId)
        .in('status', ['pending', 'reviewing'])
        .maybeSingle();

    if (error) throw error;
    state.openReport = data ?? null;
}

async function checkCanReport() {
    if (state.user.id === state.profileId) {
        state.canReport = false;
        return;
    }

    const { data, error } = await supabase.rpc('can_report_player', {
        p_target_id: state.profileId,
    });

    if (error) {
        console.warn('[player] Не удалось проверить доступ к жалобе:', error);
        state.canReport = false;
        return;
    }

    state.canReport = data === true;
}

function renderProfile() {
    const profile = state.profile;
    if (!profile) return;

    const name = profileName(profile);
    const bio = String(profile.bio ?? '').trim();
    const score = Number(profile.decency_score);

    document.title = `${name} — Flock`;
    elements.nickname.textContent = name;
    elements.username.textContent = profile.username ? `@${profile.username}` : '';
    elements.bio.textContent = bio;
    elements.bio.hidden = bio.length === 0;

    setAvatar(elements.avatar, profile.avatar_url);
    if (elements.avatar) {
        elements.avatar.alt = profile.username ? `Аватар ${profile.username}` : 'Аватар';
    }

    elements.decency.textContent = formatDecency(score);
    elements.decencyLabel.textContent = decencyLabel(score);
    elements.decencyNote.textContent = Number.isFinite(score) && score < 10000
        ? 'У игрока есть действующие штрафы.'
        : 'Действующих штрафов нет.';
}

function renderGames() {
    if (!elements.games || !elements.gameTemplate) return;

    elements.games.textContent = '';
    elements.gamesEmpty.hidden = state.games.length > 0;
    elements.games.hidden = state.games.length === 0;

    for (const row of state.games) {
        const game = row.game ?? {};
        const node = elements.gameTemplate.content.firstElementChild.cloneNode(true);

        setGameLogo(
            node.querySelector('.playerGameLogo'),
            node.querySelector('.playerGameLogoPlaceholder'),
            game.name,
            game.logo_url,
        );

        const name = node.querySelector('.playerGameName');
        if (name) name.textContent = game.name ?? 'Игра';

        const metaParts = [];
        if (row.in_game_nick) metaParts.push(row.in_game_nick);
        if (row.rank) metaParts.push(row.rank);
        if (row.role) metaParts.push(row.role);

        const meta = node.querySelector('.playerGameMeta');
        if (meta) {
            meta.textContent = metaParts.join(' · ');
            meta.hidden = metaParts.length === 0;
        }

        elements.games.append(node);
    }
}

function renderLinkedAccounts() {
    if (!elements.linked || !elements.linkedTemplate) return;

    elements.linked.textContent = '';
    elements.linkedEmpty.hidden = state.linked.length > 0;
    elements.linked.hidden = state.linked.length === 0;

    for (const row of state.linked) {
        const meta = PROVIDERS[row.provider];
        if (!meta) continue;

        const node = elements.linkedTemplate.content.firstElementChild.cloneNode(true);
        const logo = node.querySelector('.playerLinkedLogo');
        const name = node.querySelector('.playerLinkedName');
        const linkMeta = node.querySelector('.playerLinkedMeta');

        if (logo) {
            logo.src = meta.logo;
            logo.alt = meta.name;
        }

        const display = String(row.display_name ?? '').trim() || String(row.external_id ?? '').trim();
        if (name) name.textContent = display || meta.name;
        if (linkMeta) {
            linkMeta.textContent = row.verified_at
                ? `${meta.name} · подтверждён`
                : `${meta.name} · привязан вручную`;
        }

        elements.linked.append(node);
    }
}

function renderActions() {
    const isSelf = state.user.id === state.profileId;

    elements.edit.hidden = !isSelf;
    elements.write.hidden = isSelf;
    elements.friend.hidden = isSelf;
    elements.report.hidden = isSelf;
    elements.reportHint.hidden = true;

    if (isSelf) return;

    const relation = state.relation;
    elements.friend.disabled = false;

    if (!relation) {
        elements.friend.textContent = 'Добавить в друзья';
    } else if (relation.status === 'accepted') {
        elements.friend.disabled = true;
        elements.friend.textContent = 'Уже в друзьях';
    } else if (relation.status === 'pending' && relation.requester_id === state.user.id) {
        elements.friend.disabled = true;
        elements.friend.textContent = 'Заявка отправлена';
    } else if (relation.status === 'pending') {
        elements.friend.disabled = true;
        elements.friend.textContent = 'Есть входящая заявка';
        elements.friend.title = 'Заявка этого игрока ждёт в разделе «Друзья».';
    } else {
        elements.friend.disabled = true;
        elements.friend.textContent = 'Заявка уже была';
    }

    if (state.openReport) {
        elements.report.disabled = true;
        elements.report.textContent = 'Жалоба на рассмотрении';
        elements.report.title = 'Жалоба уже отправлена и ждёт решения модератора.';
        return;
    }

    elements.report.disabled = !state.canReport;
    elements.report.textContent = 'Пожаловаться';
    elements.report.title = state.canReport
        ? 'Отправить жалобу на игрока'
        : 'Жалоба доступна после общего диалога или лобби.';
    elements.reportHint.hidden = state.canReport;
}

function render() {
    renderProfile();
    renderGames();
    renderLinkedAccounts();
    renderActions();

    elements.loading.hidden = true;
    elements.error.hidden = true;
    elements.content.hidden = false;
}

function openReportDialog() {
    if (!state.canReport || state.openReport) return;

    clearMessage(elements.reportMessage);
    elements.reportForm.reset();
    elements.reportDialog.showModal();
    elements.reportReason.focus();
}

async function handleWrite() {
    setButtonBusy(elements.write, true, 'Открываем…', 'Написать');

    try {
        const { data, error } = await supabase.rpc('get_or_create_direct_conversation', {
            target_user_id: state.profileId,
        });

        if (error) throw error;
        if (!data) throw new Error('Supabase не вернул id диалога.');

        window.location.href = `flockChat.html?conversation=${encodeURIComponent(data)}`;
    } catch (error) {
        console.error('[player] Не удалось открыть чат:', error);
        toast('Не удалось открыть чат. Попробуйте ещё раз.', { type: 'error' });
        setButtonBusy(elements.write, false, 'Открываем…', 'Написать');
    }
}

async function handleAddFriend() {
    if (state.relation) return;

    setButtonBusy(elements.friend, true, 'Отправляем…', 'Добавить в друзья');

    try {
        const { data, error } = await supabase
            .from('friend_requests')
            .insert({
                requester_id: state.user.id,
                addressee_id: state.profileId,
                status: 'pending',
            })
            .select('id, status, requester_id, addressee_id')
            .single();

        if (error) {
            if (error.code === '23505') {
                await loadRelation();
                renderActions();
                toast('Связь с этим игроком уже существует.');
                return;
            }

            throw error;
        }

        state.relation = data;
        renderActions();
        toast('Заявка на добавление в друзья отправлена.');
    } catch (error) {
        console.error('[player] Не удалось отправить заявку:', error);
        toast('Не удалось отправить заявку. Попробуйте ещё раз.', { type: 'error' });
        setButtonBusy(elements.friend, false, 'Отправляем…', 'Добавить в друзья');
    }
}

function reportErrorMessage(error) {
    const message = String(error?.message ?? '');

    if (error?.code === '23505') {
        return 'Вы уже отправили жалобу на этого игрока. Она на рассмотрении.';
    }

    if (message.includes('flock:report_rate_limited')) {
        return 'Слишком много жалоб за последнее время. Попробуйте позже.';
    }

    if (message.includes('row-level security') || message.includes('violates row-level security')) {
        return 'Жалоба доступна только после общего диалога или лобби.';
    }

    if (error?.code === '23514') {
        return 'Проверьте причину и длину описания.';
    }

    return actionError(error, 'Не удалось отправить жалобу. Попробуйте ещё раз.');
}

async function handleReportSubmit(event) {
    event.preventDefault();

    const reason = elements.reportReason.value;
    const details = elements.reportDetails.value.trim();
    clearMessage(elements.reportMessage);

    if (!REPORT_REASONS.has(reason)) {
        showMessage(elements.reportMessage, 'Выберите причину жалобы.');
        return;
    }

    if (details.length > MAX_REPORT_DETAILS) {
        showMessage(elements.reportMessage, `Описание должно быть не длиннее ${MAX_REPORT_DETAILS} символов.`);
        return;
    }

    setButtonBusy(elements.reportSubmit, true, 'Отправляем…', 'Отправить жалобу');

    try {
        const { data, error } = await supabase
            .from('player_reports')
            .insert({
                reporter_id: state.user.id,
                target_id: state.profileId,
                reason,
                details: details || null,
            })
            .select('id, status, created_at')
            .single();

        if (error) throw error;

        state.openReport = data;
        elements.reportDialog.close();
        renderActions();
        toast('Жалоба отправлена на модерацию.', { type: 'info', duration: 4000 });
    } catch (error) {
        console.error('[player] Не удалось отправить жалобу:', error);
        showMessage(elements.reportMessage, reportErrorMessage(error));
    } finally {
        setButtonBusy(elements.reportSubmit, false, 'Отправляем…', 'Отправить жалобу');
    }
}

function bindEvents() {
    elements.write?.addEventListener('click', handleWrite);
    elements.friend?.addEventListener('click', handleAddFriend);
    elements.report?.addEventListener('click', openReportDialog);
    elements.reportForm?.addEventListener('submit', handleReportSubmit);

    document.querySelectorAll('[data-close-dialog]').forEach((button) => {
        button.addEventListener('click', () => button.closest('dialog')?.close());
    });

    elements.reportDialog?.addEventListener('click', (event) => {
        if (event.target === elements.reportDialog) elements.reportDialog.close();
    });

    elements.reportDialog?.addEventListener('close', () => {
        clearMessage(elements.reportMessage);
    });
}

async function initPlayer(session) {
    if (!isSupabaseConfigured()) {
        showError('Supabase не настроен. Проверьте конфигурацию сайта.');
        return;
    }

    state.user = session.user;
    state.profileId = parseProfileId();

    if (!state.profileId) {
        showError('Ссылка на профиль некорректна. Откройте профиль из списка игроков.');
        return;
    }

    bindEvents();

    let profile = null;
    try {
        profile = await fetchProfile();
    } catch (error) {
        console.error('[player] Не удалось загрузить профиль:', error);
        showError('Не удалось загрузить профиль. Обновите страницу и попробуйте ещё раз.');
        return;
    }

    if (!profile) {
        showError('Профиль не найден. Возможно, игрок удалил аккаунт или ссылка устарела.');
        return;
    }

    state.profile = profile;

    const results = await Promise.allSettled([
        loadGames(),
        loadLinkedAccounts(),
        state.user.id === state.profileId
            ? Promise.resolve()
            : loadRelation(),
        state.user.id === state.profileId
            ? Promise.resolve()
            : loadReportState(),
        state.user.id === state.profileId
            ? Promise.resolve()
            : checkCanReport(),
    ]);

    const failed = results.filter((result) => result.status === 'rejected');
    for (const result of failed) {
        console.error('[player] Не удалось загрузить часть профиля:', result.reason);
    }

    render();

    if (failed.length > 0) {
        toast('Часть данных профиля не загрузилась. Попробуйте обновить страницу.', {
            type: 'error',
            duration: 5000,
        });
    }
}

// Без активной сессии guard перенаправит на loginPage.html?next=<текущая страница>.
const session = await guardAuthenticatedPage();

if (session) {
    try {
        await initPlayer(session);
    } catch (error) {
        console.error('[player] Не удалось открыть профиль:', error);
        showError('Не удалось открыть профиль. Обновите страницу.');
    }
}
