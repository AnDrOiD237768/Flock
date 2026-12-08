import '../bootstrap.js';
import { guardAuthenticatedPage } from '../lib/guards.js';
import { supabase } from '../supabase.js';
import { USERNAME_PATTERN } from '../auth.js';
import { toast, isSafeImageUrl } from '../lib/dom.js';

const DEFAULT_AVATAR = '../img/playerAvatar.svg';
const AVATAR_BUTTON_LABEL = 'Изменить фото';
const MAX_AVATAR_SIZE = 5 * 1024 * 1024;
const MAX_GAME_FIELD_LENGTH = 64;
const MAX_LINKED_FIELD_LENGTH = 128;

const AVATAR_TYPES = new Map([
    ['image/png', 'png'],
    ['image/jpeg', 'jpg'],
    ['image/jpg', 'jpg'],
    ['image/webp', 'webp'],
    ['image/gif', 'gif'],
]);

const PROVIDERS = {
    steam: { name: 'Steam', idLabel: 'Ник или SteamID64' },
    epic: { name: 'Epic Games', idLabel: 'Ник или ID Epic Games' },
};
const PROVIDER_ORDER = ['steam', 'epic'];

const DECENCY_REASONS = {
    insult: 'Оскорбления и токсичность',
    cheating: 'Читы или нечестная игра',
    scam: 'Мошенничество',
    spam: 'Спам и реклама',
    inappropriate: 'Неприемлемый контент',
    other: 'Другое',
};

const elements = {
    avatar: document.getElementById('accountAvatar'),
    avatarEdit: document.getElementById('avatarEditButton'),
    avatarInput: document.getElementById('avatarInput'),
    nickname: document.getElementById('accountNickname'),
    username: document.getElementById('accountUsername'),
    email: document.getElementById('accountEmail'),
    bio: document.getElementById('accountBio'),
    decency: document.getElementById('accountDecency'),
    profileEdit: document.getElementById('profileEditButton'),

    syncInfo: document.querySelector('.syncInfo'),
    steamStatus: document.getElementById('steamStatus'),
    epicStatus: document.getElementById('epicStatus'),
    steamAction: document.getElementById('steamAction'),
    epicAction: document.getElementById('epicAction'),

    friendsList: document.getElementById('friendsList'),
    friendsEmpty: document.getElementById('friendsEmpty'),
    friendTemplate: document.getElementById('friendItemTemplate'),

    decencyHistory: document.getElementById('decencyHistory'),
    decencyHistoryEmpty: document.getElementById('decencyHistoryEmpty'),
    decencyTemplate: document.getElementById('decencyEventTemplate'),
    moderationLink: document.getElementById('moderationLink'),

    gamesGrid: document.getElementById('gamesGrid'),
    gamesHint: document.getElementById('gamesHint'),
    gamesEmpty: document.getElementById('gamesEmpty'),
    gameTemplate: document.getElementById('gameItemTemplate'),

    profileDialog: document.getElementById('profileDialog'),
    profileForm: document.getElementById('profileForm'),
    profileUsername: document.getElementById('profileUsername'),
    profileDisplayName: document.getElementById('profileDisplayName'),
    profileBio: document.getElementById('profileBio'),
    profileMessage: document.getElementById('profileMessage'),
    profileSubmit: document.getElementById('profileSubmit'),

    linkedDialog: document.getElementById('linkedDialog'),
    linkedForm: document.getElementById('linkedForm'),
    linkedTitle: document.getElementById('linkedTitle'),
    linkedIdLabel: document.getElementById('linkedIdLabel'),
    linkedExternalId: document.getElementById('linkedExternalId'),
    linkedDisplayName: document.getElementById('linkedDisplayName'),
    linkedMessage: document.getElementById('linkedMessage'),
    linkedSubmit: document.getElementById('linkedSubmit'),
    linkedUnlink: document.getElementById('linkedUnlink'),

    gameDialog: document.getElementById('gameDialog'),
    gameForm: document.getElementById('gameForm'),
    gameTitle: document.getElementById('gameTitle'),
    gameDialogLogo: document.getElementById('gameDialogLogo'),
    gameDialogLogoPlaceholder: document.getElementById('gameDialogLogoPlaceholder'),
    gameDialogName: document.getElementById('gameDialogName'),
    gameNick: document.getElementById('gameNick'),
    gameRank: document.getElementById('gameRank'),
    gameRole: document.getElementById('gameRole'),
    gameMessage: document.getElementById('gameMessage'),
    gameSubmit: document.getElementById('gameSubmit'),
    gameRemove: document.getElementById('gameRemove'),
};

const state = {
    user: null,
    profile: null,
    games: [],
    profileGames: new Map(),
    linked: new Map(),
    friends: [],
    decencyEvents: [],
    linkedProvider: null,
    gameId: null,
};

function formatDecency(value) {
    const score = Number(value);
    if (!Number.isFinite(score)) return '0';

    return String(Math.trunc(score)).replace(/\B(?=(\d{3})+(?!\d))/g, '.');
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

function gameInitial(name) {
    const value = String(name ?? '').trim();
    return value ? value.charAt(0).toUpperCase() : '?';
}

function setGameLogo(img, placeholder, name, logoUrl) {
    if (!img || !placeholder) return;

    const initial = gameInitial(name);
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

function actionError(error, fallback) {
    if (error instanceof Error && /[А-Яа-яЁё]/.test(error.message)) {
        return error.message;
    }

    return fallback;
}

function setButtonBusy(button, busy, busyText, idleText) {
    if (!button) return;

    button.disabled = busy;
    button.textContent = busy ? busyText : idleText;
}

function openDialog(dialog) {
    if (!dialog) return;

    if (dialog.open) dialog.close();
    dialog.showModal();
}

async function fetchProfile(user) {
    const columns = 'id, username, display_name, avatar_url, bio, decency_score';
    const { data, error } = await supabase
        .from('profiles')
        .select(columns)
        .eq('id', user.id)
        .maybeSingle();

    if (error) throw error;
    if (data) return data;

    // На случай, если триггер создания профиля не сработал.
    const username = `player_${user.id.replace(/-/g, '').slice(0, 12)}`;
    const { data: created, error: insertError } = await supabase
        .from('profiles')
        .insert({ id: user.id, username, display_name: username })
        .select(columns)
        .single();

    if (insertError) {
        // Профиль мог успеть создать триггер между select и insert.
        if (insertError.code === '23505') {
            const { data: existing, error: retryError } = await supabase
                .from('profiles')
                .select(columns)
                .eq('id', user.id)
                .maybeSingle();

            if (!retryError && existing) return existing;
        }

        throw insertError;
    }

    return created;
}

function renderProfile() {
    const profile = state.profile;
    if (!profile) return;

    const displayName = String(profile.display_name ?? '').trim();
    const bio = String(profile.bio ?? '').trim();
    const email = String(state.user?.email ?? '').trim();

    elements.nickname.textContent = displayName || profile.username || 'Игрок';
    elements.username.textContent = profile.username ? `@${profile.username}` : '';
    elements.email.textContent = email || 'Почта не указана';
    elements.decency.textContent = formatDecency(profile.decency_score);

    elements.bio.textContent = bio;
    elements.bio.hidden = bio.length === 0;

    setAvatar(elements.avatar, profile.avatar_url);
    elements.avatarEdit.disabled = false;
    elements.profileEdit.disabled = false;
}

async function loadGames() {
    const [gamesResult, profileGamesResult] = await Promise.all([
        supabase
            .from('games')
            .select('id, slug, name, logo_url, sort_order, is_active')
            .eq('is_active', true)
            .order('sort_order', { ascending: true })
            .order('name', { ascending: true }),
        supabase
            .from('profile_games')
            .select('game_id, in_game_nick, rank, role, is_favorite')
            .eq('profile_id', state.user.id),
    ]);

    if (gamesResult.error) throw gamesResult.error;
    if (profileGamesResult.error) throw profileGamesResult.error;

    state.games = gamesResult.data ?? [];
    state.profileGames = new Map(
        (profileGamesResult.data ?? []).map((row) => [row.game_id, row]),
    );

    renderGames();
}

function renderGames() {
    if (!elements.gamesGrid) return;

    elements.gamesGrid.textContent = '';
    elements.gamesEmpty.hidden = state.games.length > 0;

    if (state.games.length === 0) {
        elements.gamesHint.hidden = true;
        return;
    }

    elements.gamesHint.textContent = state.profileGames.size === 0
        ? 'Игры не выбраны. Нажмите на игру, чтобы добавить её в профиль.'
        : 'Нажмите на игру, чтобы добавить её, изменить ранг/роль или убрать из профиля.';
    elements.gamesHint.hidden = false;

    // Выбранные игры показываем первыми, остальные — приглушёнными.
    const ordered = [...state.games].sort((a, b) => {
        const selectedA = state.profileGames.has(a.id) ? 1 : 0;
        const selectedB = state.profileGames.has(b.id) ? 1 : 0;
        if (selectedA !== selectedB) return selectedB - selectedA;

        return (a.sort_order ?? 0) - (b.sort_order ?? 0)
            || String(a.name ?? '').localeCompare(String(b.name ?? ''), 'ru');
    });

    for (const game of ordered) {
        const profileGame = state.profileGames.get(game.id);
        const node = elements.gameTemplate.content.firstElementChild.cloneNode(true);

        node.dataset.gameId = game.id;
        node.classList.toggle('disabled', !profileGame);
        node.title = profileGame ? 'Изменить игру' : 'Добавить игру';
        node.setAttribute(
            'aria-label',
            `${game.name}: ${profileGame ? 'изменить' : 'добавить'}`,
        );

        setGameLogo(
            node.querySelector('.gameLogo'),
            node.querySelector('.gameLogoPlaceholder'),
            game.name,
            game.logo_url,
        );

        const name = node.querySelector('.gameName');
        if (name) name.textContent = game.name ?? '';

        const meta = node.querySelector('.gameMeta');
        const metaParts = [];
        if (profileGame?.in_game_nick) metaParts.push(profileGame.in_game_nick);
        if (profileGame?.rank) metaParts.push(profileGame.rank);
        if (profileGame?.role) metaParts.push(profileGame.role);

        if (meta) {
            meta.textContent = metaParts.join(' · ');
            meta.hidden = metaParts.length === 0;
        }

        elements.gamesGrid.append(node);
    }
}

async function loadLinkedAccounts() {
    const { data, error } = await supabase
        .from('linked_accounts')
        .select('id, provider, external_id, display_name, verified_at')
        .eq('profile_id', state.user.id)
        .order('created_at', { ascending: true });

    if (error) throw error;

    state.linked = new Map();
    for (const row of data ?? []) {
        if (PROVIDERS[row.provider]) state.linked.set(row.provider, row);
    }

    renderLinkedAccounts();
}

function renderLinkedAccounts() {
    for (const provider of PROVIDER_ORDER) {
        const meta = PROVIDERS[provider];
        const row = state.linked.get(provider);
        const status = provider === 'steam' ? elements.steamStatus : elements.epicStatus;
        const action = provider === 'steam' ? elements.steamAction : elements.epicAction;
        const button = elements.syncInfo?.querySelector(`[data-provider="${provider}"]`);

        if (row) {
            const label = String(row.display_name ?? '').trim() || row.external_id;

            if (status) {
                status.textContent = label;
                status.title = row.display_name
                    ? `${row.display_name} (${row.external_id})`
                    : row.external_id;
                status.classList.remove('notSynced');
                status.classList.add('synced');
            }
            if (action) action.textContent = 'Изменить';
        } else {
            if (status) {
                status.textContent = 'не синхронизирован';
                status.title = '';
                status.classList.remove('synced');
                status.classList.add('notSynced');
            }
            if (action) action.textContent = 'Привязать';
        }

        if (button) {
            button.title = row
                ? `${meta.name}: изменить привязанный аккаунт`
                : `${meta.name}: привязать аккаунт`;
            button.setAttribute('aria-label', button.title);
        }
    }
}

function friendName(profile) {
    return String(profile.display_name ?? '').trim()
        || String(profile.username ?? '').trim()
        || 'Игрок';
}

async function loadFriends() {
    const userId = state.user.id;
    const { data: rows, error } = await supabase
        .from('friend_requests')
        .select('requester_id, addressee_id')
        .eq('status', 'accepted')
        .or(`requester_id.eq.${userId},addressee_id.eq.${userId}`);

    if (error) throw error;

    const friendIds = [];
    const seen = new Set();

    for (const row of rows ?? []) {
        const friendId = row.requester_id === userId ? row.addressee_id : row.requester_id;
        if (!friendId || friendId === userId || seen.has(friendId)) continue;

        seen.add(friendId);
        friendIds.push(friendId);
    }

    if (friendIds.length === 0) {
        state.friends = [];
        renderFriends();
        return;
    }

    const { data: profiles, error: profilesError } = await supabase
        .from('profiles')
        .select('id, username, display_name, avatar_url')
        .in('id', friendIds);

    if (profilesError) throw profilesError;

    state.friends = (profiles ?? []).sort(
        (a, b) => friendName(a).localeCompare(friendName(b), 'ru'),
    );

    renderFriends();
}

function renderFriends() {
    if (!elements.friendsList) return;

    elements.friendsList.textContent = '';
    elements.friendsEmpty.hidden = state.friends.length > 0;

    if (state.friends.length === 0) {
        elements.friendsEmpty.textContent = 'Друзей пока нет';
        return;
    }

    for (const friend of state.friends) {
        const node = elements.friendTemplate.content.firstElementChild.cloneNode(true);

        setAvatar(node.querySelector('.friendAvatar'), friend.avatar_url);

        const name = node.querySelector('.friendName');
        if (name) name.textContent = friendName(friend);

        if (node instanceof HTMLAnchorElement) {
            node.href = `playerPage.html?id=${encodeURIComponent(friend.id)}`;
            node.setAttribute('aria-label', `Открыть профиль ${friendName(friend)}`);
        }

        node.title = friend.username ? `@${friend.username}` : friendName(friend);
        elements.friendsList.append(node);
    }
}

/* ------------------------------------------------------------------ */
/* История порядочности                                               */
/* ------------------------------------------------------------------ */

function formatHistoryDate(value) {
    const date = new Date(value);
    if (Number.isNaN(date.getTime())) return '';
    return date.toLocaleDateString('ru-RU', {
        day: '2-digit',
        month: '2-digit',
        year: 'numeric',
    });
}

function renderDecencyHistory() {
    if (!elements.decencyHistory) return;

    elements.decencyHistory.textContent = '';
    elements.decencyHistoryEmpty.hidden = state.decencyEvents.length > 0;
    elements.decencyHistory.hidden = state.decencyEvents.length === 0;

    if (state.decencyEvents.length === 0) return;

    for (const event of state.decencyEvents) {
        const node = elements.decencyTemplate.content.firstElementChild.cloneNode(true);
        const delta = Number(event.delta);
        const created = formatHistoryDate(event.created_at);
        const expires = event.expires_at ? formatHistoryDate(event.expires_at) : '';

        const reason = node.querySelector('.decencyEventReason');
        if (reason) {
            reason.textContent = DECENCY_REASONS[event.reason] || 'Нарушение';
        }

        const meta = node.querySelector('.decencyEventMeta');
        if (meta) {
            const parts = [];
            if (created) parts.push(`Штраф от ${created}`);
            if (expires && new Date(event.expires_at).getTime() > Date.now()) {
                parts.push(`действует до ${expires}`);
            } else if (expires) {
                parts.push('срок истёк');
            }
            meta.textContent = parts.join(' · ');
        }

        const amount = node.querySelector('.decencyEventDelta');
        if (amount) {
            amount.textContent = Number.isFinite(delta) && delta > 0 ? `+${delta}` : String(delta);
            amount.classList.toggle('decencyEventDelta--positive', Number.isFinite(delta) && delta > 0);
        }

        elements.decencyHistory.append(node);
    }
}

async function loadDecencyHistory() {
    const { data, error } = await supabase
        .from('decency_events')
        .select('id, delta, reason, created_at, expires_at')
        .eq('profile_id', state.user.id)
        .order('created_at', { ascending: false })
        .limit(20);

    if (error) throw error;

    state.decencyEvents = data ?? [];
    renderDecencyHistory();
}

async function loadModeratorStatus() {
    if (!elements.moderationLink) return;

    const { data, error } = await supabase.rpc('is_moderator');
    if (error) {
        console.warn('[account] Не удалось проверить права модератора:', error);
        return;
    }

    elements.moderationLink.hidden = data !== true;
}

async function handleAvatarChange(event) {
    const file = event.target.files?.[0];
    event.target.value = '';

    if (!file || !state.user || !state.profile) return;

    const extension = AVATAR_TYPES.get(file.type);
    if (!extension) {
        toast('Поддерживаются только PNG, JPEG, WebP и GIF.', { type: 'error' });
        return;
    }

    if (file.size > MAX_AVATAR_SIZE) {
        toast('Файл слишком большой. Максимальный размер — 5 МБ.', { type: 'error' });
        return;
    }

    setButtonBusy(elements.avatarEdit, true, 'Загрузка…', AVATAR_BUTTON_LABEL);

    try {
        const path = `${state.user.id}/avatar-${Date.now()}.${extension}`;
        const { error: uploadError } = await supabase.storage
            .from('avatars')
            .upload(path, file, {
                cacheControl: '3600',
                contentType: file.type,
                upsert: true,
            });

        if (uploadError) throw uploadError;

        const { data: publicData } = supabase.storage.from('avatars').getPublicUrl(path);
        const publicUrl = publicData?.publicUrl;
        if (!publicUrl) throw new Error('Не удалось получить ссылку на аватар.');

        const previousUrl = state.profile.avatar_url;
        const { data: updated, error: updateError } = await supabase
            .from('profiles')
            .update({ avatar_url: publicUrl })
            .eq('id', state.user.id)
            .select('id, username, display_name, avatar_url, bio, decency_score')
            .single();

        if (updateError) throw updateError;

        state.profile = updated ?? { ...state.profile, avatar_url: publicUrl };
        renderProfile();
        toast('Аватар обновлён.', { type: 'info', duration: 2000 });

        // Старый файл удаляем только после успешного обновления профиля.
        removeStoredAvatar(previousUrl).catch((error) => {
            console.warn('[account] Не удалось удалить старый аватар:', error);
        });
    } catch (error) {
        console.error('[account] Не удалось загрузить аватар:', error);
        toast('Не удалось загрузить аватар. Попробуйте ещё раз.', { type: 'error' });
    } finally {
        setButtonBusy(elements.avatarEdit, false, 'Загрузка…', AVATAR_BUTTON_LABEL);
    }
}

function getStoragePath(url) {
    if (!url || !state.user) return null;

    try {
        const parsed = new URL(String(url), window.location.href);
        const marker = '/storage/v1/object/public/avatars/';
        const index = parsed.pathname.indexOf(marker);
        if (index === -1) return null;

        const path = decodeURIComponent(parsed.pathname.slice(index + marker.length));
        return path.startsWith(`${state.user.id}/`) ? path : null;
    } catch {
        return null;
    }
}

async function removeStoredAvatar(url) {
    const path = getStoragePath(url);
    if (!path) return;

    const { error } = await supabase.storage.from('avatars').remove([path]);
    if (error) throw error;
}

function openProfileDialog() {
    if (!state.profile) return;

    clearMessage(elements.profileMessage);
    elements.profileUsername.value = state.profile.username ?? '';
    elements.profileDisplayName.value = state.profile.display_name ?? '';
    elements.profileBio.value = state.profile.bio ?? '';
    openDialog(elements.profileDialog);
    elements.profileUsername.focus();
}

function validateProfileFields({ username, displayName, bio }) {
    if (!USERNAME_PATTERN.test(username)) {
        return 'Ник: от 3 до 24 символов, только латиница, цифры и подчёркивание.';
    }
    if (displayName.length > 48) {
        return 'Отображаемое имя должно быть не длиннее 48 символов.';
    }
    if (bio.length > 500) {
        return 'Описание должно быть не длиннее 500 символов.';
    }

    return '';
}

async function handleProfileSubmit(event) {
    event.preventDefault();

    if (!state.profile || !state.user) return;

    const username = elements.profileUsername.value.trim();
    const displayName = elements.profileDisplayName.value.trim();
    const bio = elements.profileBio.value.trim();
    clearMessage(elements.profileMessage);

    const validationError = validateProfileFields({ username, displayName, bio });
    if (validationError) {
        showMessage(elements.profileMessage, validationError);
        return;
    }

    setButtonBusy(elements.profileSubmit, true, 'Сохраняем…', 'Сохранить');

    try {
        const { data, error } = await supabase
            .from('profiles')
            .update({
                username,
                display_name: displayName || null,
                bio: bio || null,
            })
            .eq('id', state.user.id)
            .select('id, username, display_name, avatar_url, bio, decency_score')
            .single();

        if (error) {
            if (error.code === '23505') throw new Error('Этот ник уже занят. Выберите другой.');
            if (error.code === '23514') throw new Error('Проверьте длину и формат полей.');
            throw error;
        }

        state.profile = data;
        renderProfile();
        elements.profileDialog.close();
        toast('Профиль обновлён.', { type: 'info', duration: 2000 });
    } catch (error) {
        console.error('[account] Не удалось сохранить профиль:', error);
        showMessage(
            elements.profileMessage,
            actionError(error, 'Не удалось сохранить профиль. Попробуйте ещё раз.'),
        );
    } finally {
        setButtonBusy(elements.profileSubmit, false, 'Сохраняем…', 'Сохранить');
    }
}

function openLinkedDialog(provider) {
    const meta = PROVIDERS[provider];
    if (!meta) return;

    state.linkedProvider = provider;
    const row = state.linked.get(provider);

    clearMessage(elements.linkedMessage);
    elements.linkedTitle.textContent = row
        ? `${meta.name}: изменить аккаунт`
        : `${meta.name}: привязка аккаунта`;
    elements.linkedIdLabel.textContent = meta.idLabel;
    elements.linkedExternalId.value = row?.external_id ?? '';
    elements.linkedDisplayName.value = row?.display_name ?? '';
    elements.linkedUnlink.hidden = !row;
    openDialog(elements.linkedDialog);
    elements.linkedExternalId.focus();
}

async function handleLinkedSubmit(event) {
    event.preventDefault();

    const provider = state.linkedProvider;
    const meta = PROVIDERS[provider];
    if (!provider || !meta || !state.user) return;

    const externalId = elements.linkedExternalId.value.trim();
    const displayName = elements.linkedDisplayName.value.trim();
    clearMessage(elements.linkedMessage);

    if (!externalId) {
        showMessage(elements.linkedMessage, 'Укажите ник или ID игрового аккаунта.');
        return;
    }

    if (externalId.length > MAX_LINKED_FIELD_LENGTH
        || displayName.length > MAX_LINKED_FIELD_LENGTH) {
        showMessage(
            elements.linkedMessage,
            `Максимальная длина поля — ${MAX_LINKED_FIELD_LENGTH} символов.`,
        );
        return;
    }

    const existing = state.linked.get(provider);
    setButtonBusy(elements.linkedSubmit, true, 'Сохраняем…', 'Сохранить');

    try {
        const request = existing
            ? supabase
                .from('linked_accounts')
                .update({ external_id: externalId, display_name: displayName || null })
                .eq('id', existing.id)
                .eq('profile_id', state.user.id)
            : supabase
                .from('linked_accounts')
                .insert({
                    profile_id: state.user.id,
                    provider,
                    external_id: externalId,
                    display_name: displayName || null,
                });

        const { data, error } = await request
            .select('id, provider, external_id, display_name, verified_at')
            .single();

        if (error) {
            if (error.code === '23505') {
                throw new Error('Этот игровой аккаунт уже привязан к другому профилю.');
            }
            if (error.code === '23514') {
                throw new Error('Проверьте ник или ID игрового аккаунта.');
            }
            throw error;
        }

        state.linked.set(provider, data);
        renderLinkedAccounts();
        elements.linkedDialog.close();
        toast(`${meta.name}: аккаунт сохранён.`, { type: 'info', duration: 2000 });
    } catch (error) {
        console.error('[account] Не удалось сохранить привязку:', error);
        showMessage(
            elements.linkedMessage,
            actionError(error, 'Не удалось сохранить привязку. Попробуйте ещё раз.'),
        );
    } finally {
        setButtonBusy(elements.linkedSubmit, false, 'Сохраняем…', 'Сохранить');
    }
}

async function handleLinkedUnlink() {
    const provider = state.linkedProvider;
    const meta = PROVIDERS[provider];
    const row = provider ? state.linked.get(provider) : null;

    if (!row || !meta || !state.user) return;
    if (!window.confirm(`Отвязать аккаунт ${meta.name}?`)) return;

    setButtonBusy(elements.linkedUnlink, true, 'Отвязываем…', 'Отвязать');

    try {
        const { error } = await supabase
            .from('linked_accounts')
            .delete()
            .eq('id', row.id)
            .eq('profile_id', state.user.id);

        if (error) throw error;

        state.linked.delete(provider);
        renderLinkedAccounts();
        elements.linkedDialog.close();
        toast(`${meta.name}: аккаунт отвязан.`, { type: 'info', duration: 2000 });
    } catch (error) {
        console.error('[account] Не удалось отвязать аккаунт:', error);
        showMessage(
            elements.linkedMessage,
            'Не удалось отвязать аккаунт. Попробуйте ещё раз.',
        );
    } finally {
        setButtonBusy(elements.linkedUnlink, false, 'Отвязываем…', 'Отвязать');
    }
}

function openGameDialog(gameId) {
    const game = state.games.find((item) => item.id === gameId);
    if (!game) return;

    state.gameId = gameId;
    const profileGame = state.profileGames.get(gameId);

    clearMessage(elements.gameMessage);
    elements.gameTitle.textContent = profileGame
        ? `Игра: ${game.name}`
        : `Добавить игру: ${game.name}`;
    elements.gameDialogName.textContent = game.name ?? '';
    setGameLogo(
        elements.gameDialogLogo,
        elements.gameDialogLogoPlaceholder,
        game.name,
        game.logo_url,
    );
    elements.gameNick.value = profileGame?.in_game_nick ?? '';
    elements.gameRank.value = profileGame?.rank ?? '';
    elements.gameRole.value = profileGame?.role ?? '';
    elements.gameRemove.hidden = !profileGame;
    openDialog(elements.gameDialog);
    elements.gameNick.focus();
}

async function handleGameSubmit(event) {
    event.preventDefault();

    const gameId = state.gameId;
    if (!gameId || !state.user) return;

    const inGameNick = elements.gameNick.value.trim();
    const rank = elements.gameRank.value.trim();
    const role = elements.gameRole.value.trim();
    clearMessage(elements.gameMessage);

    if ([inGameNick, rank, role].some((value) => value.length > MAX_GAME_FIELD_LENGTH)) {
        showMessage(
            elements.gameMessage,
            `Максимальная длина поля — ${MAX_GAME_FIELD_LENGTH} символов.`,
        );
        return;
    }

    setButtonBusy(elements.gameSubmit, true, 'Сохраняем…', 'Сохранить');

    try {
        const { data, error } = await supabase
            .from('profile_games')
            .upsert({
                profile_id: state.user.id,
                game_id: gameId,
                in_game_nick: inGameNick || null,
                rank: rank || null,
                role: role || null,
            }, { onConflict: 'profile_id,game_id' })
            .select('game_id, in_game_nick, rank, role, is_favorite')
            .single();

        if (error) {
            if (error.code === '23514') throw new Error('Проверьте длину полей игры.');
            throw error;
        }

        state.profileGames.set(gameId, data);
        renderGames();
        elements.gameDialog.close();
        toast('Игра сохранена в профиле.', { type: 'info', duration: 2000 });
    } catch (error) {
        console.error('[account] Не удалось сохранить игру:', error);
        showMessage(
            elements.gameMessage,
            actionError(error, 'Не удалось сохранить игру. Попробуйте ещё раз.'),
        );
    } finally {
        setButtonBusy(elements.gameSubmit, false, 'Сохраняем…', 'Сохранить');
    }
}

async function handleGameRemove() {
    const gameId = state.gameId;
    if (!gameId || !state.user) return;

    setButtonBusy(elements.gameRemove, true, 'Удаляем…', 'Удалить из профиля');

    try {
        const { error } = await supabase
            .from('profile_games')
            .delete()
            .eq('profile_id', state.user.id)
            .eq('game_id', gameId);

        if (error) throw error;

        state.profileGames.delete(gameId);
        renderGames();
        elements.gameDialog.close();
        toast('Игра удалена из профиля.', { type: 'info', duration: 2000 });
    } catch (error) {
        console.error('[account] Не удалось удалить игру:', error);
        showMessage(
            elements.gameMessage,
            'Не удалось удалить игру. Попробуйте ещё раз.',
        );
    } finally {
        setButtonBusy(elements.gameRemove, false, 'Удаляем…', 'Удалить из профиля');
    }
}

function bindEvents() {
    elements.avatarEdit?.addEventListener('click', () => elements.avatarInput?.click());
    elements.avatarInput?.addEventListener('change', handleAvatarChange);
    elements.profileEdit?.addEventListener('click', openProfileDialog);
    elements.profileForm?.addEventListener('submit', handleProfileSubmit);

    elements.syncInfo?.addEventListener('click', (event) => {
        const button = event.target.closest('[data-provider]');
        if (!button) return;
        openLinkedDialog(button.dataset.provider);
    });

    elements.linkedForm?.addEventListener('submit', handleLinkedSubmit);
    elements.linkedUnlink?.addEventListener('click', handleLinkedUnlink);

    elements.gamesGrid?.addEventListener('click', (event) => {
        const item = event.target.closest('[data-game-id]');
        if (!item) return;
        openGameDialog(item.dataset.gameId);
    });

    elements.gameForm?.addEventListener('submit', handleGameSubmit);
    elements.gameRemove?.addEventListener('click', handleGameRemove);

    document.querySelectorAll('[data-close-dialog]').forEach((button) => {
        button.addEventListener('click', () => button.closest('dialog')?.close());
    });

    document.querySelectorAll('dialog').forEach((dialog) => {
        dialog.addEventListener('click', (event) => {
            if (event.target === dialog) dialog.close();
        });
        dialog.addEventListener('close', () => {
            clearMessage(dialog.querySelector('.formMessage'));
        });
    });
}

async function loadAccount() {
    try {
        state.profile = await fetchProfile(state.user);
        renderProfile();
    } catch (error) {
        console.error('[account] Не удалось загрузить профиль:', error);
        elements.nickname.textContent = 'Не удалось загрузить профиль';
        toast('Не удалось загрузить профиль. Обновите страницу.', {
            type: 'error',
            duration: 5000,
        });
        return;
    }

    const results = await Promise.allSettled([
        loadGames(),
        loadLinkedAccounts(),
        loadFriends(),
        loadDecencyHistory(),
        loadModeratorStatus(),
    ]);
    const failed = results.filter((result) => result.status === 'rejected');

    for (const result of failed) {
        console.error('[account] Не удалось загрузить часть данных:', result.reason);
    }

    if (failed.length > 0) {
        toast('Часть данных профиля не загрузилась. Попробуйте обновить страницу.', {
            type: 'error',
            duration: 5000,
        });
    }
}

async function initAccount(session) {
    state.user = session.user;
    elements.avatarEdit.disabled = true;
    elements.profileEdit.disabled = true;
    bindEvents();
    await loadAccount();
}

// Без активной сессии guard перенаправит на loginPage.html?next=accountPage.html.
const session = await guardAuthenticatedPage();

if (session) {
    try {
        await initAccount(session);
    } catch (error) {
        console.error('[account] Не удалось инициализировать страницу:', error);
        toast('Не удалось открыть профиль. Обновите страницу.', {
            type: 'error',
            duration: 5000,
        });
    }
}
