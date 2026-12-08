import '../bootstrap.js';
import { supabase, isSupabaseConfigured } from '../supabase.js';
import { getSession } from '../auth.js';
import { debounce, toast, isSafeImageUrl } from '../lib/dom.js';

const DEFAULT_AVATAR = '../img/playerAvatar.svg';

const LANGUAGE_LABELS = {
    ru: 'Русский',
    en: 'English',
    es: 'Español',
    de: 'Deutsch',
    fr: 'Français',
};

const elements = {
    template: document.getElementById('playerCardTemplate'),
    playersList: document.getElementById('playersList'),
    playersEmpty: document.getElementById('playersEmpty'),
    createLobbyBtn: document.getElementById('createLobbyBtn'),
    createLobbyDialog: document.getElementById('createLobbyDialog'),
    createLobbyForm: document.getElementById('createLobbyForm'),
    createLobbySubmit: document.getElementById('createLobbySubmit'),
    createLobbyMessage: document.getElementById('createLobbyMessage'),
    lobbyGame: document.getElementById('lobbyGame'),
    lobbyTitle: document.getElementById('lobbyTitle'),
    lobbyDescription: document.getElementById('lobbyDescription'),
    lobbyLanguage: document.getElementById('lobbyLanguage'),
    lobbySlots: document.getElementById('lobbySlots'),
    gameCheckboxes: document.querySelectorAll('#filters [data-filter="game"]'),
    decencyCheckboxes: document.querySelectorAll('#filters [data-filter="decency"]'),
    languageCheckboxes: document.querySelectorAll('#filters [data-filter="language"]'),
};

const state = {
    games: [],
    gamesBySlug: new Map(),
    user: null,
    userLanguage: 'ru',
};

function formatDecency(value) {
    const score = Number(value);
    if (!Number.isFinite(score)) return '0';

    return String(Math.trunc(score)).replace(/\B(?=(\d{3})+(?!\d))/g, '.');
}

/* Относительное время для шапки карточки: «только что», «5 мин назад» и т.д. */
function formatRelativeTime(value) {
    const date = new Date(value);
    if (Number.isNaN(date.getTime())) return '';

    const diffMs = Date.now() - date.getTime();
    if (diffMs < 60000) return 'только что';

    const minutes = Math.floor(diffMs / 60000);
    if (minutes < 60) return `${minutes} мин назад`;

    const hours = Math.floor(minutes / 60);
    if (hours < 24) return `${hours} ч назад`;

    const days = Math.floor(hours / 24);
    if (days < 7) return `${days} дн назад`;

    return date.toLocaleDateString('ru-RU', {
        day: '2-digit',
        month: '2-digit',
        year: 'numeric',
    });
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

/* Логотип игры: без безопасного URL или при ошибке загрузки картинку скрываем,
   бейдж остаётся с названием игры. */
function setGameLogo(img, url) {
    if (!img) return;

    const source = isSafeImageUrl(url) ? String(url).trim() : '';

    if (!source) {
        img.hidden = true;
        img.removeAttribute('src');
        return;
    }

    img.hidden = false;
    img.onerror = () => {
        img.onerror = null;
        img.hidden = true;
    };
    img.src = source;
}

async function loadGames() {
    if (!isSupabaseConfigured()) return;

    const { data, error } = await supabase
        .from('games')
        .select('id, slug, name')
        .eq('is_active', true)
        .order('sort_order', { ascending: true })
        .order('name', { ascending: true });

    if (error) {
        console.error('[match] Не удалось загрузить справочник игр:', error);
        return;
    }

    state.games = data ?? [];
    state.gamesBySlug = new Map(state.games.map((game) => [game.slug, game.id]));
    renderGameSelect();
}

function renderGameSelect() {
    const select = elements.lobbyGame;
    if (!select) return;

    select.innerHTML = '<option value="">Выберите игру</option>';
    for (const game of state.games) {
        const option = document.createElement('option');
        option.value = game.id;
        option.textContent = game.name;
        select.append(option);
    }
}

function readFilters() {
    const gameIds = [];
    for (const box of elements.gameCheckboxes) {
        if (box.checked) {
            const id = state.gamesBySlug.get(box.dataset.gameSlug ?? '');
            if (id) gameIds.push(id);
        }
    }

    const decencyRanges = [];
    for (const box of elements.decencyCheckboxes) {
        if (box.checked) {
            decencyRanges.push({
                min: Number(box.dataset.decencyMin ?? 0),
                max: Number(box.dataset.decencyMax ?? 0),
            });
        }
    }

    const languages = [];
    for (const box of elements.languageCheckboxes) {
        if (box.checked) {
            languages.push(box.value);
        }
    }

    return { gameIds, decencyRanges, languages };
}

/* Считает вступивших участников анкеты (без владельца). */
async function loadMemberCounts(lobbyIds) {
    const counts = new Map();
    if (!lobbyIds.length) return counts;

    const { data, error } = await supabase
        .from('lobby_members')
        .select('lobby_id')
        .in('lobby_id', lobbyIds)
        .eq('role', 'member');

    if (error) {
        console.error('[match] Не удалось посчитать участников:', error);
        return counts;
    }

    for (const row of data ?? []) {
        counts.set(row.lobby_id, (counts.get(row.lobby_id) ?? 0) + 1);
    }

    return counts;
}

async function loadLobbies() {
    if (!isSupabaseConfigured()) {
        toast('Supabase не настроен. Заполните js/config.js.', {
            type: 'error',
            duration: 5000,
        });
        renderLobbies([]);
        return;
    }

    try {
        const filters = readFilters();

        // Порядочность хранится в профиле владельца, поэтому по ней сначала
        // собираем id подходящих профилей. Язык — свойство самой анкеты и
        // фильтруется напрямую по lobbies.language.
        const hasDecencyFilter = filters.decencyRanges.length > 0;
        let profileIds = null;

        if (hasDecencyFilter) {
            const decencyFilter = filters.decencyRanges
                .map((r) => `and(decency_score.gte.${r.min},decency_score.lte.${r.max})`)
                .join(',');

            const { data: profiles, error: profilesError } = await supabase
                .from('profiles')
                .select('id')
                .or(decencyFilter);

            if (profilesError) throw profilesError;

            profileIds = new Set((profiles ?? []).map((p) => p.id));
            if (profileIds.size === 0) {
                renderLobbies([]);
                return;
            }
        }

        let lobbyQuery = supabase
            .from('lobbies')
            .select(
                'id, owner_id, title, description, language, slots_total, created_at, owner:profiles!lobbies_owner_id_fkey(username, display_name, avatar_url, decency_score), game:games(name, logo_url, slug)',
            )
            .eq('status', 'open')
            .order('created_at', { ascending: false });

        if (filters.gameIds.length > 0) {
            lobbyQuery = lobbyQuery.in('game_id', filters.gameIds);
        }

        if (filters.languages.length > 0) {
            lobbyQuery = lobbyQuery.in('language', filters.languages);
        }

        if (hasDecencyFilter) {
            lobbyQuery = lobbyQuery.in('owner_id', [...profileIds]);
        }

        const { data: lobbies, error } = await lobbyQuery;
        if (error) throw error;

        const list = lobbies ?? [];
        const memberCounts = await loadMemberCounts(list.map((lobby) => lobby.id));

        renderLobbies(list, memberCounts);
    } catch (error) {
        console.error('[match] Не удалось загрузить анкеты:', error);
        toast('Не удалось загрузить анкеты. Попробуйте ещё раз.', {
            type: 'error',
            duration: 5000,
        });
        renderLobbies([]);
    }
}

function renderLobbies(lobbies, memberCounts = new Map()) {
    if (!elements.playersList || !elements.playersEmpty || !elements.template) return;

    elements.playersList.textContent = '';

    if (lobbies.length === 0) {
        elements.playersEmpty.hidden = false;
        elements.playersList.hidden = true;
        return;
    }

    elements.playersEmpty.hidden = true;
    elements.playersList.hidden = false;

    for (const lobby of lobbies) {
        const owner = (lobby && lobby.owner) || {};
        const game = (lobby && lobby.game) || {};
        const isOwn = state.user && lobby.owner_id === state.user.id;
        const node = elements.template.content.firstElementChild.cloneNode(true);

        node.dataset.lobbyId = lobby.id;
        node.dataset.ownerId = lobby.owner_id;

        const title = node.querySelector('.playerCard__title');
        if (title) {
            title.textContent = lobby.title || 'Анкета без названия';
            title.id = `lobbyTitle-${lobby.id}`;
            node.setAttribute('aria-labelledby', title.id);
        }

        const date = node.querySelector('.playerCard__date');
        if (date) {
            date.textContent = formatRelativeTime(lobby.created_at);

            const createdAt = new Date(lobby.created_at);
            if (!Number.isNaN(createdAt.getTime())) {
                date.dateTime = createdAt.toISOString();
            }
        }

        setGameLogo(node.querySelector('.playerGame__logo'), game.logo_url);

        const gameName = node.querySelector('.playerGame__name');
        if (gameName) {
            gameName.textContent = game.name || 'Игра';
        }

        const description = node.querySelector('.playerCard__desc');
        if (description) {
            const text = typeof lobby.description === 'string' ? lobby.description.trim() : '';
            description.textContent = text;
            description.hidden = text === '';
            description.title = text;
        }

        const nick = node.querySelector('.playerNick');
        const nickText = owner.display_name || owner.username || 'Игрок';
        if (nick) {
            nick.textContent = nickText;
        }

        const profileHref = `playerPage.html?id=${encodeURIComponent(lobby.owner_id)}`;
        node.querySelectorAll('[data-profile-link]').forEach((link) => {
            link.href = profileHref;
        });

        const lang = node.querySelector('.playerLang');
        if (lang) {
            lang.textContent = LANGUAGE_LABELS[lobby.language] || lobby.language || '—';
        }

        const totalSlots = Number(lobby.slots_total) > 0
            ? Math.trunc(Number(lobby.slots_total))
            : 5;
        const filledSlots = 1 + (memberCounts.get(lobby.id) ?? 0);

        const slots = node.querySelector('.playerSlots');
        if (slots) {
            slots.textContent = `${filledSlots} / ${totalSlots}`;
        }

        const slotsChip = node.querySelector('.playerChip--slots');
        if (slotsChip) {
            slotsChip.classList.toggle('playerChip--full', filledSlots >= totalSlots);
        }

        const avatar = node.querySelector('.playerAvatar');
        setAvatar(avatar, owner.avatar_url);
        if (avatar) {
            avatar.alt = owner.username ? `Аватар ${owner.username}` : 'аватар';
        }

        const decency = node.querySelector('.playerDecency');
        if (decency) {
            decency.textContent = formatDecency(owner.decency_score);
        }

        const closeBtn = node.querySelector('.closeLobbyBtn');
        const chatBtn = node.querySelector('.openChatBtn');

        if (isOwn) {
            closeBtn.hidden = false;
            chatBtn.hidden = true;
        } else {
            closeBtn.hidden = true;
            chatBtn.hidden = false;
            chatBtn.setAttribute('aria-label', `Открыть чат с ${nickText}`);
        }

        elements.playersList.append(node);
    }
}

function clearCreateMessage() {
    if (!elements.createLobbyMessage) return;
    elements.createLobbyMessage.textContent = '';
    elements.createLobbyMessage.hidden = true;
}

function showCreateMessage(text) {
    if (!elements.createLobbyMessage) return;
    elements.createLobbyMessage.textContent = text;
    elements.createLobbyMessage.hidden = false;
}

function setCreateButtonBusy(busy) {
    if (!elements.createLobbySubmit) return;
    elements.createLobbySubmit.disabled = busy;
    elements.createLobbySubmit.textContent = busy ? 'Публикуем…' : 'Опубликовать';
}

function openCreateDialog() {
    if (!elements.createLobbyDialog) return;
    elements.createLobbyForm.reset();
    elements.lobbySlots.value = 5;
    if (state.userLanguage) {
        elements.lobbyLanguage.value = state.userLanguage;
    }
    clearCreateMessage();
    elements.createLobbyDialog.showModal();
}

async function handleCreateSubmit(event) {
    event.preventDefault();
    if (!state.user) return;

    const gameId = elements.lobbyGame.value;
    if (!gameId) {
        showCreateMessage('Выберите игру.');
        return;
    }

    setCreateButtonBusy(true);
    clearCreateMessage();

    try {
        const { error } = await supabase
            .from('lobbies')
            .insert({
                owner_id: state.user.id,
                game_id: gameId,
                title: elements.lobbyTitle.value.trim(),
                description: elements.lobbyDescription.value.trim() || null,
                language: elements.lobbyLanguage.value,
                slots_total: Number(elements.lobbySlots.value) || 5,
                status: 'open',
            });

        if (error) throw error;

        elements.createLobbyDialog.close();
        toast('Анкета опубликована.', { type: 'info', duration: 3000 });
        loadLobbies();
    } catch (error) {
        console.error('[match] Не удалось создать анкету:', error);
        showCreateMessage('Не удалось создать анкету. Попробуйте ещё раз.');
    } finally {
        setCreateButtonBusy(false);
    }
}

async function loadUserProfile() {
    if (!state.user) return;

    const { data, error } = await supabase
        .from('profiles')
        .select('language')
        .eq('id', state.user.id)
        .maybeSingle();

    if (error) {
        console.error('[match] Не удалось загрузить язык профиля:', error);
        return;
    }

    if (data?.language) {
        state.userLanguage = data.language;
    }
}

/* Находит существующий личный диалог с пользователем или создаёт новый. */
async function getOrCreateDirectConversation(otherUserId) {
    const { data, error } = await supabase.rpc('get_or_create_direct_conversation', {
        target_user_id: otherUserId,
    });

    if (error) throw error;
    if (!data) throw new Error('Supabase не вернул id диалога.');

    return data;
}

function bindCardActions() {
    elements.playersList.addEventListener('click', async (event) => {
        const chatBtn = event.target.closest('.openChatBtn');
        if (chatBtn) {
            event.preventDefault();

            const card = chatBtn.closest('.playerCard');
            const ownerId = card?.dataset.ownerId;
            if (!ownerId) return;

            if (!state.user) {
                window.location.replace('loginPage.html?mode=login&next=matchPage.html');
                return;
            }

            try {
                const conversationId = await getOrCreateDirectConversation(ownerId);
                window.location.href = `flockChat.html?conversation=${conversationId}`;
            } catch (error) {
                console.error('[match] Не удалось открыть чат:', error);
                toast('Не удалось открыть чат. Попробуйте ещё раз.', {
                    type: 'error',
                    duration: 5000,
                });
            }
            return;
        }

        const closeBtn = event.target.closest('.closeLobbyBtn');
        if (closeBtn) {
            const card = closeBtn.closest('.playerCard');
            const lobbyId = card?.dataset.lobbyId;
            if (!lobbyId || !state.user) return;

            if (!window.confirm('Закрыть анкету?')) return;

            try {
                const { error } = await supabase
                    .from('lobbies')
                    .update({ status: 'closed' })
                    .eq('id', lobbyId)
                    .eq('owner_id', state.user.id);

                if (error) throw error;

                toast('Анкета закрыта.', { type: 'info', duration: 3000 });
                loadLobbies();
            } catch (error) {
                console.error('[match] Не удалось закрыть анкету:', error);
                toast('Не удалось закрыть анкету. Попробуйте ещё раз.', {
                    type: 'error',
                    duration: 5000,
                });
            }
        }
    });
}

function bindCreateLobby() {
    if (!elements.createLobbyBtn || !elements.createLobbyDialog) return;

    elements.createLobbyBtn.addEventListener('click', openCreateDialog);

    elements.createLobbyDialog.addEventListener('click', (event) => {
        if (event.target === elements.createLobbyDialog) {
            elements.createLobbyDialog.close();
        }
    });

    elements.createLobbyForm.addEventListener('submit', handleCreateSubmit);
}

function bindFilters() {
    const allCheckboxes = [
        ...elements.gameCheckboxes,
        ...elements.decencyCheckboxes,
        ...elements.languageCheckboxes,
    ];

    const reload = debounce(() => {
        loadLobbies();
    }, 300);

    for (const box of allCheckboxes) {
        box.addEventListener('change', reload);
    }
}

async function init() {
    await loadGames();

    const session = await getSession();
    state.user = session?.user ?? null;

    if (state.user) {
        elements.createLobbyBtn.hidden = false;
        await loadUserProfile();
    }

    loadLobbies();
    bindFilters();
    bindCreateLobby();
    bindCardActions();
}

init();
