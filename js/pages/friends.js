import '../bootstrap.js';
import { guardAuthenticatedPage } from '../lib/guards.js';
import { supabase, isSupabaseConfigured } from '../supabase.js';
import { toast } from '../lib/dom.js';

const DEFAULT_AVATAR = '../img/playerAvatar.svg';
const SEARCH_LIMIT = 30;

const elements = {
    searchInput: document.getElementById('searchInput'),
    searchButton: document.getElementById('searchButton'),
    searchEmpty: document.getElementById('searchEmpty'),
    searchResults: document.getElementById('searchResults'),

    incomingEmpty: document.getElementById('incomingEmpty'),
    incomingList: document.getElementById('incomingList'),

    outgoingEmpty: document.getElementById('outgoingEmpty'),
    outgoingList: document.getElementById('outgoingList'),

    friendsEmpty: document.getElementById('friendsEmpty'),
    friendsList: document.getElementById('friendsList'),

    friendTemplate: document.getElementById('friendCardTemplate'),
    incomingTemplate: document.getElementById('incomingRequestTemplate'),
    outgoingTemplate: document.getElementById('outgoingRequestTemplate'),
    searchTemplate: document.getElementById('searchResultTemplate'),
};

const state = {
    user: null,
    query: '',
};

function formatDecency(value) {
    const score = Number(value);
    if (!Number.isFinite(score)) return '0';
    return String(Math.trunc(score)).replace(/\B(?=(\d{3})+(?!\d))/g, '.');
}

function friendName(profile) {
    return String(profile.display_name ?? '').trim()
        || String(profile.username ?? '').trim()
        || 'Игрок';
}

function setAvatar(img, url) {
    if (!img) return;

    const source = String(url ?? '').trim() || DEFAULT_AVATAR;
    img.onerror = () => {
        img.onerror = null;
        img.src = DEFAULT_AVATAR;
    };
    img.src = source;
}

function setBusy(button, busy, busyText, idleText) {
    if (!button) return;
    button.disabled = busy;
    button.textContent = busy ? busyText : idleText;
}

function escapeLikePattern(value) {
    return String(value ?? '').replace(/([%_\\])/g, '\\$1');
}

function renderList(container, emptyNode, items, template, prepare) {
    if (!container || !template) return;

    container.textContent = '';
    if (emptyNode) emptyNode.hidden = items.length > 0;
    if (items.length === 0) return;

    for (const item of items) {
        const node = template.content.firstElementChild.cloneNode(true);
        prepare(node, item);
        container.append(node);
    }
}

/* ------------------------------------------------------------------ */
/* Загрузка списков                                                   */
/* ------------------------------------------------------------------ */

async function loadIncoming() {
    const { data: rows, error } = await supabase
        .from('friend_requests')
        .select(`
            id, status, created_at, requester_id, addressee_id,
            requester:profiles!friend_requests_requester_id_fkey(
                id, username, display_name, avatar_url, decency_score
            ),
            addressee:profiles!friend_requests_addressee_id_fkey(
                id, username, display_name, avatar_url, decency_score
            )
        `)
        .eq('addressee_id', state.user.id)
        .eq('status', 'pending')
        .order('created_at', { ascending: false });

    if (error) throw error;

    renderList(
        elements.incomingList,
        elements.incomingEmpty,
        rows ?? [],
        elements.incomingTemplate,
        (node, row) => {
            const requester = row.requester ?? {};
            node.dataset.requestId = row.id;
            node.dataset.requesterId = row.requester_id;

            setAvatar(node.querySelector('.friendAvatar'), requester.avatar_url);
            node.querySelector('.nickname').textContent = friendName(requester);
            node.querySelector('.decencyAmount').textContent = formatDecency(requester.decency_score);

            const accept = node.querySelector('[data-action="accept"]');
            const decline = node.querySelector('[data-action="decline"]');
            accept.textContent = 'Принять';
            decline.textContent = 'Отклонить';
        },
    );
}

async function loadOutgoing() {
    const { data: rows, error } = await supabase
        .from('friend_requests')
        .select(`
            id, status, created_at, requester_id, addressee_id,
            requester:profiles!friend_requests_requester_id_fkey(
                id, username, display_name, avatar_url, decency_score
            ),
            addressee:profiles!friend_requests_addressee_id_fkey(
                id, username, display_name, avatar_url, decency_score
            )
        `)
        .eq('requester_id', state.user.id)
        .eq('status', 'pending')
        .order('created_at', { ascending: false });

    if (error) throw error;

    renderList(
        elements.outgoingList,
        elements.outgoingEmpty,
        rows ?? [],
        elements.outgoingTemplate,
        (node, row) => {
            const addressee = row.addressee ?? {};
            node.dataset.requestId = row.id;
            node.dataset.addresseeId = row.addressee_id;

            setAvatar(node.querySelector('.friendAvatar'), addressee.avatar_url);
            node.querySelector('.nickname').textContent = friendName(addressee);
            node.querySelector('.decencyAmount').textContent = formatDecency(addressee.decency_score);

            node.querySelector('[data-action="cancel"]').textContent = 'Отменить';
        },
    );
}

async function loadFriends() {
    const userId = state.user.id;
    const { data: rows, error } = await supabase
        .from('friend_requests')
        .select(`
            id, status, requester_id, addressee_id,
            requester:profiles!friend_requests_requester_id_fkey(
                id, username, display_name, avatar_url, decency_score
            ),
            addressee:profiles!friend_requests_addressee_id_fkey(
                id, username, display_name, avatar_url, decency_score
            )
        `)
        .eq('status', 'accepted')
        .or(`requester_id.eq.${userId},addressee_id.eq.${userId}`);

    if (error) throw error;

    const friends = [];
    const seen = new Set();

    for (const row of rows ?? []) {
        const isRequester = row.requester_id === userId;
        const friend = isRequester ? row.addressee : row.requester;
        const friendId = isRequester ? row.addressee_id : row.requester_id;
        if (!friend || !friendId || friendId === userId || seen.has(friendId)) continue;

        seen.add(friendId);
        friends.push({ ...friend, requestId: row.id, requester_id: row.requester_id, addressee_id: row.addressee_id });
    }

    friends.sort((a, b) => friendName(a).localeCompare(friendName(b), 'ru'));

    renderList(
        elements.friendsList,
        elements.friendsEmpty,
        friends,
        elements.friendTemplate,
        (node, friend) => {
            node.dataset.friendId = friend.id;
            node.dataset.requestId = friend.requestId;

            setAvatar(node.querySelector('.friendAvatar'), friend.avatar_url);
            node.querySelector('.nickname').textContent = friendName(friend);
            node.querySelector('.decencyAmount').textContent = formatDecency(friend.decency_score);

            node.querySelector('[data-action="write"]').textContent = 'Написать';
            node.querySelector('[data-action="remove"]').textContent = 'Удалить из друзей';
        },
    );
}

/* ------------------------------------------------------------------ */
/* Поиск игроков                                                      */
/* ------------------------------------------------------------------ */

function applyConnectionState(button, row, userId) {
    if (!button) return;

    if (!row) {
        button.disabled = false;
        button.textContent = 'Добавить в друзья';
        return;
    }

    button.disabled = true;

    if (row.status === 'accepted') {
        button.textContent = 'Уже в друзьях';
    } else if (row.status === 'pending') {
        button.textContent = row.requester_id === userId ? 'Заявка отправлена' : 'Есть заявка';
    } else {
        button.textContent = 'Заявка уже была';
    }
}

// Существующие связи между текущим пользователем и найденными профилями.
async function loadConnections(profileIds) {
    const map = new Map();
    if (!state.user || profileIds.length === 0) return map;

    const userId = state.user.id;
    const { data: rows, error } = await supabase
        .from('friend_requests')
        .select('id, requester_id, addressee_id, status')
        .or(`requester_id.eq.${userId},addressee_id.eq.${userId}`);

    if (error) throw error;

    const wanted = new Set(profileIds);
    for (const row of rows ?? []) {
        const otherId = row.requester_id === userId ? row.addressee_id : row.requester_id;
        if (wanted.has(otherId)) map.set(otherId, row);
    }
    return map;
}

async function handleSearch() {
    const query = String(elements.searchInput.value ?? '').trim();
    if (!query) {
        toast('Введите ник игрока.');
        return;
    }

    state.query = query;
    setBusy(elements.searchButton, true, 'Ищем…', 'Найти');

    try {
        const pattern = `%${escapeLikePattern(query)}%`;
        const { data: profiles, error } = await supabase
            .from('profiles')
            .select('id, username, display_name, avatar_url, decency_score')
            .ilike('username', pattern)
            .neq('id', state.user.id)
            .order('username', { ascending: true })
            .limit(SEARCH_LIMIT);

        if (error) throw error;

        const found = profiles ?? [];
        const connections = await loadConnections(found.map((profile) => profile.id));

        renderList(
            elements.searchResults,
            elements.searchEmpty,
            found,
            elements.searchTemplate,
            (node, profile) => {
                node.dataset.profileId = profile.id;

                setAvatar(node.querySelector('.friendAvatar'), profile.avatar_url);
                node.querySelector('.nickname').textContent = friendName(profile);
                node.querySelector('.decencyAmount').textContent = formatDecency(profile.decency_score);
                applyConnectionState(
                    node.querySelector('[data-action="add"]'),
                    connections.get(profile.id),
                    state.user.id,
                );
            },
        );
    } catch (error) {
        console.error('[friends] Поиск не удался:', error);
        toast('Не удалось выполнить поиск. Попробуйте ещё раз.', { type: 'error' });
    } finally {
        setBusy(elements.searchButton, false, 'Ищем…', 'Найти');
    }
}

async function refreshAfterSearch() {
    if (!state.query) return;
    await handleSearch();
}

/* ------------------------------------------------------------------ */
/* Действия с заявками                                                */
/* ------------------------------------------------------------------ */

async function requestExistsBetween(userId, otherId) {
    const { data: rows, error } = await supabase
        .from('friend_requests')
        .select('id, status, requester_id, addressee_id')
        .or(
            `and(requester_id.eq.${userId},addressee_id.eq.${otherId}),`
            + `and(requester_id.eq.${otherId},addressee_id.eq.${userId})`,
        );

    if (error) throw error;
    return rows ?? [];
}

async function handleAddFriend(profileId, button) {
    if (!state.user) return;
    const requesterId = state.user.id;
    if (requesterId === profileId) return;

    setBusy(button, true, 'Отправляем…', 'Добавить в друзья');
    try {
        const existing = await requestExistsBetween(requesterId, profileId);
        if (existing.length > 0) {
            const row = existing[0];
            if (row.status === 'accepted') {
                toast('Вы уже добавили этого игрока в друзья.');
            } else if (row.status === 'pending' && row.requester_id === requesterId) {
                toast('Заявка этому игроку уже отправлена.');
            } else if (row.status === 'pending') {
                toast('Этот игрок уже прислал вам заявку — посмотрите входящие.');
            } else {
                toast('Не удалось отправить заявку: уже существует связь с этим игроком.');
            }
            await refreshAfterSearch();
            return;
        }

        const { error } = await supabase
            .from('friend_requests')
            .insert({ requester_id: requesterId, addressee_id: profileId, status: 'pending' });

        if (error) throw error;

        const card = button.closest('.friend');
        card?.remove();
        toast('Заявка на добавление в друзья отправлена.');
        await Promise.all([loadOutgoing(), refreshAfterSearch()]);
    } catch (error) {
        console.error('[friends] Не удалось отправить заявку:', error);
        toast('Не удалось отправить заявку. Попробуйте ещё раз.', { type: 'error' });
    } finally {
        setBusy(button, false, 'Отправляем…', 'Добавить в друзья');
    }
}

async function handleRequestAction(requestId, newStatus, button) {
    const idleText = button.textContent;
    setBusy(button, true, 'Обрабатываем…', idleText);
    try {
        const { error } = await supabase
            .from('friend_requests')
            .update({ status: newStatus })
            .eq('id', requestId);

        if (error) throw error;

        const labels = { accepted: 'Заявка принята.', declined: 'Заявка отклонена.', cancelled: 'Заявка отменена.' };
        toast(labels[newStatus] || 'Готово.');

        await Promise.all([loadIncoming(), loadOutgoing()]);
        if (newStatus === 'accepted') {
            await loadFriends();
        }
        await refreshAfterSearch();
    } catch (error) {
        console.error('[friends] Не удалось обновить заявку:', error);
        toast('Не удалось обновить заявку. Попробуйте ещё раз.', { type: 'error' });
    } finally {
        setBusy(button, false, 'Обрабатываем…', idleText);
    }
}

async function handleRemoveFriend(requestId, button) {
    if (!window.confirm('Удалить этого пользователя из друзей?')) return;

    setBusy(button, true, 'Удаляем…', 'Удалить из друзей');
    try {
        const { error } = await supabase
            .from('friend_requests')
            .delete()
            .eq('id', requestId);

        if (error) throw error;

        toast('Пользователь удалён из друзей.');
        await Promise.all([loadFriends(), refreshAfterSearch()]);
    } catch (error) {
        console.error('[friends] Не удалось удалить из друзей:', error);
        toast('Не удалось удалить из друзей. Попробуйте ещё раз.', { type: 'error' });
    } finally {
        setBusy(button, false, 'Удаляем…', 'Удалить из друзей');
    }
}

/* ------------------------------------------------------------------ */
/* Личные диалоги                                                     */
/* ------------------------------------------------------------------ */

async function findDirectConversationId(profileId) {
    const userId = state.user.id;

    const { data: myMemberships } = await supabase
        .from('conversation_members')
        .select('conversation_id, profile_id')
        .eq('profile_id', userId);

    const myConvIds = (myMemberships ?? []).map((m) => m.conversation_id);
    if (myConvIds.length === 0) return null;

    const { data: conversations } = await supabase
        .from('conversations')
        .select('id, kind')
        .in('id', myConvIds);

    const directIds = new Set(
        (conversations ?? [])
            .filter((c) => c.kind === 'direct')
            .map((c) => c.id),
    );
    if (directIds.size === 0) return null;

    const { data: memberships } = await supabase
        .from('conversation_members')
        .select('conversation_id, profile_id')
        .in('conversation_id', [...directIds]);

    for (const m of memberships ?? []) {
        if (m.profile_id === profileId && directIds.has(m.conversation_id)) {
            return m.conversation_id;
        }
    }
    return null;
}

async function createDirectConversation(profileId) {
    const { data: conversation, error } = await supabase
        .from('conversations')
        .insert({ kind: 'direct', created_by: state.user.id })
        .select('id')
        .single();

    if (error) throw error;

    const { error: membersError } = await supabase
        .from('conversation_members')
        .insert([
            { conversation_id: conversation.id, profile_id: state.user.id },
            { conversation_id: conversation.id, profile_id: profileId },
        ]);

    if (membersError) throw membersError;
    return conversation.id;
}

async function handleWrite(profileId) {
    let conversationId;
    try {
        conversationId = await findDirectConversationId(profileId);
        if (!conversationId) {
            conversationId = await createDirectConversation(profileId);
        }
    } catch (error) {
        console.error('[friends] Не удалось найти/создать диалог:', error);
        toast('Не удалось открыть чат. Попробуйте ещё раз.', { type: 'error' });
        return;
    }

    window.location.href = `flockChat.html?conversation=${conversationId}`;
}

/* ------------------------------------------------------------------ */
/* Обработчики кликов                                                 */
/* ------------------------------------------------------------------ */

function onSearchResultClick(event) {
    const button = event.target.closest('button[data-action]');
    if (!button) return;
    const card = button.closest('.searchResult');
    if (!card) return;

    if (button.dataset.action === 'add') {
        handleAddFriend(card.dataset.profileId, button);
    }
}

function onIncomingClick(event) {
    const button = event.target.closest('button[data-action]');
    if (!button) return;
    const card = button.closest('.requestCard');
    if (!card) return;

    if (button.dataset.action === 'accept') {
        handleRequestAction(card.dataset.requestId, 'accepted', button);
    } else if (button.dataset.action === 'decline') {
        handleRequestAction(card.dataset.requestId, 'declined', button);
    }
}

function onOutgoingClick(event) {
    const button = event.target.closest('button[data-action]');
    if (!button) return;
    const card = button.closest('.requestCard');
    if (!card) return;

    if (button.dataset.action === 'cancel') {
        handleRequestAction(card.dataset.requestId, 'cancelled', button);
    }
}

function onFriendsClick(event) {
    const button = event.target.closest('button[data-action]');
    if (!button) return;
    const card = button.closest('.friendCard');
    if (!card) return;

    if (button.dataset.action === 'write') {
        handleWrite(card.dataset.friendId);
    } else if (button.dataset.action === 'remove') {
        handleRemoveFriend(card.dataset.requestId, button);
    }
}

function bindEvents() {
    elements.searchButton?.addEventListener('click', handleSearch);
    elements.searchInput?.addEventListener('keydown', (event) => {
        if (event.key === 'Enter') handleSearch();
    });

    elements.searchResults?.addEventListener('click', onSearchResultClick);
    elements.incomingList?.addEventListener('click', onIncomingClick);
    elements.outgoingList?.addEventListener('click', onOutgoingClick);
    elements.friendsList?.addEventListener('click', onFriendsClick);
}

/* ------------------------------------------------------------------ */
/* Инициализация                                                      */
/* ------------------------------------------------------------------ */

async function initFriends(session) {
    if (!isSupabaseConfigured()) {
        toast('Supabase не настроен. Заполните js/config.js.', { type: 'error', duration: 5000 });
        return;
    }

    state.user = session.user;
    bindEvents();

    try {
        await Promise.all([loadIncoming(), loadOutgoing(), loadFriends()]);
    } catch (error) {
        console.error('[friends] Не удалось загрузить данные:', error);
        toast('Не удалось загрузить список друзей и заявок. Обновите страницу.', {
            type: 'error',
            duration: 5000,
        });
    }
}

// Без активной сессии guard перенаправит на loginPage.html?next=friendsPage.html.
const session = await guardAuthenticatedPage();

if (session) {
    try {
        await initFriends(session);
    } catch (error) {
        console.error('[friends] Не удалось инициализировать страницу:', error);
        toast('Не удалось открыть страницу друзей. Обновите страницу.', {
            type: 'error',
            duration: 5000,
        });
    }
}
