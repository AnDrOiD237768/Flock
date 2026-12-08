import '../bootstrap.js';
import { guardAuthenticatedPage } from '../lib/guards.js';
import { supabase, isSupabaseConfigured } from '../supabase.js';
import { toast, isSafeImageUrl } from '../lib/dom.js';
import { isEncryptedBody } from '../lib/crypto.js';
import { createKeyring } from '../lib/keyring.js';

const DEFAULT_AVATAR = '../img/playerAvatar.svg';
const MESSAGE_LIMIT = 4000;
const COUNTER_WARN_AT = 3600;
const MOBILE_QUERY = '(max-width: 768px)';
const mobileMedia = window.matchMedia(MOBILE_QUERY);

// Сквозное шифрование: включено по умолчанию и только для личных диалогов.
// Лобби-чаты общие, поэтому там переписка идёт открытым текстом (enc_version = 0).
const E2E_ENABLED = true;

// Ограничения на спам. Значения должны совпадать с триггером
// public.enforce_message_limits() из supabase/0005_chat_limits.sql.
const RATE = {
    windowMs: 10_000,
    windowMax: 8,
    minuteMs: 60_000,
    minuteMax: 40,
};
const RATE_COOLDOWN_MS = 10_000;

const E2E_NOTICE_TEXT = {
    locked: 'Приватный ключ не найден в этом браузере. Пока вы не сбросите ключ, отправлять сообщения нельзя, а старые зашифрованные сообщения не расшифровать.',
    'no-local-key': 'Приватный ключ не найден в этом браузере. Сбросьте ключ, чтобы снова отправлять сообщения. Старые сообщения останутся нечитаемыми.',
    'key-mismatch': 'Ключ этого браузера не совпадает с ключом аккаунта. Сбросьте ключ, чтобы снова отправлять сообщения.',
    'broken-local-key': 'Локальный ключ повреждён. Сбросьте его, чтобы снова отправлять сообщения.',
    network: 'Не удалось получить ключ шифрования. Проверьте соединение и повторите попытку.',
    'missing-schema': 'Сервер чата не обновлён: примените SQL-миграции 0004 и 0005.',
    unsupported: 'Браузер не поддерживает WebCrypto, поэтому сквозное шифрование недоступно.',
    'storage-unavailable': 'Браузер не разрешил сохранить ключ шифрования (IndexedDB).',
    'publish-failed': 'Не удалось опубликовать публичный ключ. Повторите попытку.',
    error: 'Не удалось подготовить ключ шифрования. Повторите попытку.',
    off: 'Сквозное шифрование недоступно.',
};

const E2E_RESET_REASONS = new Set(['no-local-key', 'key-mismatch', 'broken-local-key']);

const elements = {
    mainContent: document.getElementById('mainContent'),
    chatHeader: document.getElementById('chatHeader'),
    chatBack: document.getElementById('chatBack'),
    chatBadge: document.getElementById('chatBadge'),
    chatBadgeText: document.getElementById('chatBadgeText'),
    keyNotice: document.getElementById('keyNotice'),
    keyNoticeText: document.getElementById('keyNoticeText'),
    keyReset: document.getElementById('keyReset'),
    keyRetry: document.getElementById('keyRetry'),
    chatMessages: document.getElementById('chatMessages'),
    messagesEmpty: document.getElementById('messagesEmpty'),
    chatForm: document.getElementById('chatForm'),
    messageInput: document.getElementById('messageInput'),
    messageCounter: document.getElementById('messageCounter'),
    sendButton: document.getElementById('sendButton'),

    replyBar: document.getElementById('replyBar'),
    replyBarAuthor: document.getElementById('replyBarAuthor'),
    replyBarText: document.getElementById('replyBarText'),
    replyCancel: document.getElementById('replyCancel'),

    friendsList: document.getElementById('friendsList'),
    dialogsEmpty: document.getElementById('dialogsEmpty'),

    dialogTemplate: document.getElementById('dialogTemplate'),
    messageTemplate: document.getElementById('messageTemplate'),
};

const state = {
    user: null,
    e2e: null,            // экземпляр keyring
    e2eReady: false,      // готово к шифрованию/расшифровке
    dialogs: [],
    activeId: null,
    activeKind: null,     // 'direct' | 'lobby' | null
    activePeerId: null,   // id собеседника в активном личном диалоге
    channel: null,
    messagesById: new Map(),
    loadToken: 0,
    sending: false,
    messageStatus: new Map(), // messageId -> 'sent' | 'read'
    peerReadAt: new Map(),    // conversationId -> last_read_at собеседника
    replyTarget: null,        // { id, author, text }
    sendTimes: [],            // метки успешных отправок для клиентского лимита
    cooldownUntil: 0,
    cooldownTimer: null,
    limitWarned: false,
};

/* ------------------------------------------------------------------ */
/* Вспомогательные функции                                            */
/* ------------------------------------------------------------------ */

function activeDialog() {
    if (!state.activeId) return null;
    return state.dialogs.find((dialog) => dialog.id === state.activeId) ?? null;
}

function countChars(text) {
    return Array.from(String(text ?? '')).length;
}

function normalizeBody(raw) {
    return Array.from(String(raw ?? '').trim()).slice(0, MESSAGE_LIMIT).join('');
}

function chatError(code, message) {
    const error = new Error(message);
    error.code = code;
    return error;
}

function displayName(profile) {
    if (!profile) return 'Диалог';

    return String(profile.display_name ?? '').trim()
        || String(profile.username ?? '').trim()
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

function formatPreview(body, encVersion) {
    if (Number(encVersion) === 1 || isEncryptedBody(body)) {
        return 'Зашифрованное сообщение';
    }

    return String(body ?? '').replace(/\s+/g, ' ').trim();
}

function timeValue(value) {
    const parsed = Date.parse(value ?? '');
    return Number.isFinite(parsed) ? parsed : 0;
}

function formatTime(value) {
    const date = new Date(value ?? '');
    if (!Number.isFinite(date.getTime())) return '';
    return date.toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' });
}

/* ------------------------------------------------------------------ */
/* Шифрование                                                         */
/* ------------------------------------------------------------------ */

function updateE2EUI() {
    const dialog = activeDialog();
    const isDirect = dialog?.kind === 'direct';
    const ready = state.e2eReady;
    const status = state.e2e?.status ?? 'off';
    const reason = state.e2e?.reason ?? null;

    if (elements.chatBadge && elements.chatBadgeText) {
        if (!dialog) {
            elements.chatBadge.hidden = true;
        } else if (!isDirect) {
            elements.chatBadge.hidden = false;
            elements.chatBadge.className = 'chatBadge is-plain';
            elements.chatBadgeText.textContent = 'Общий чат · без шифрования';
        } else if (ready) {
            elements.chatBadge.hidden = false;
            elements.chatBadge.className = 'chatBadge is-on';
            elements.chatBadgeText.textContent = 'Сквозное шифрование';
        } else {
            elements.chatBadge.hidden = false;
            elements.chatBadge.className = 'chatBadge is-warn';
            elements.chatBadgeText.textContent = 'Шифрование недоступно';
        }
    }

    if (elements.keyNotice) {
        const showNotice = Boolean(dialog) && isDirect && !ready;
        elements.keyNotice.hidden = !showNotice;

        if (showNotice) {
            elements.keyNoticeText.textContent = E2E_NOTICE_TEXT[reason]
                ?? E2E_NOTICE_TEXT[status]
                ?? E2E_NOTICE_TEXT.error;

            const resettable = E2E_RESET_REASONS.has(reason);
            if (elements.keyReset) {
                elements.keyReset.hidden = !resettable;
            }
            if (elements.keyRetry) {
                elements.keyRetry.hidden = resettable || reason === 'unsupported';
            }
        } else {
            if (elements.keyReset) {
                elements.keyReset.hidden = true;
            }
            if (elements.keyRetry) {
                elements.keyRetry.hidden = true;
            }
        }
    }
}

async function initE2E() {
    if (!E2E_ENABLED) {
        state.e2e = null;
        state.e2eReady = false;
        updateE2EUI();
        applyComposerState();
        return;
    }

    try {
        state.e2e = await createKeyring(supabase, state.user.id);
        state.e2eReady = state.e2e.status === 'ready';
    } catch (error) {
        console.warn('[e2e] Хранилище ключей не инициализировано:', error);
        state.e2e = null;
        state.e2eReady = false;
    }

    updateE2EUI();
    applyComposerState();
}

async function handleKeyReset() {
    if (!state.e2e) {
        toast('Ключ шифрования ещё не инициализирован.', { type: 'error', duration: 4000 });
        return;
    }

    if (!window.confirm('Сбросить ключ шифрования? Старые зашифрованные сообщения станут нечитаемыми, а собеседники увидят новый ключ.')) {
        return;
    }

    try {
        await state.e2e.reset();
        state.e2eReady = state.e2e.status === 'ready';
        updateE2EUI();
        applyComposerState();

        // Перерисовываем ленту: часть сообщений могла быть скрыта как
        // «зашифровано» из-за недоступного ключа.
        if (state.e2eReady && state.activeId) {
            await renderFeed();
        }

        if (state.e2eReady) {
            toast('Ключ сброшен. Новый ключ опубликован.', { duration: 3000 });
        } else {
            toast('Не удалось сбросить ключ. Попробуйте ещё раз.', { type: 'error', duration: 4000 });
        }
    } catch (error) {
        console.error('[e2e] Не удалось сбросить ключ:', error);
        toast('Не удалось сбросить ключ.', { type: 'error', duration: 4000 });
    }
}

async function handleKeyRetry() {
    if (!state.user) return;

    if (elements.keyRetry) {
        elements.keyRetry.disabled = true;
    }

    try {
        await initE2E();
    } finally {
        if (elements.keyRetry) {
            elements.keyRetry.disabled = false;
        }
    }

    if (state.e2eReady && state.activeId) {
        await renderFeed();
    }

    if (state.e2eReady) {
        toast('Шифрование готово.', { duration: 2500 });
    } else {
        toast('Не удалось подготовить шифрование. Попробуйте ещё раз.', {
            type: 'error',
            duration: 4000,
        });
    }
}

/* ------------------------------------------------------------------ */
/* Композер: доступность, счётчик и кулдаун                           */
/* ------------------------------------------------------------------ */

function applyComposerState() {
    if (!elements.messageInput || !elements.sendButton) return;

    const hasDialog = Boolean(state.activeId);
    const e2eBlocked = hasDialog && state.activeKind === 'direct' && !state.e2eReady;
    const coolingDown = state.cooldownUntil > Date.now();

    elements.messageInput.disabled = !hasDialog || e2eBlocked;
    elements.messageInput.placeholder = !hasDialog
        ? 'Выберите диалог...'
        : e2eBlocked
            ? 'Шифрование недоступно'
            : 'Введите сообщение...';
    elements.sendButton.disabled = !hasDialog || e2eBlocked || state.sending || coolingDown;

    updateCounter();
}

function updateCounter() {
    const counter = elements.messageCounter;
    if (!counter) return;

    const hasDialog = Boolean(state.activeId);
    counter.hidden = !hasDialog;
    if (!hasDialog) return;

    const chars = countChars(elements.messageInput?.value ?? '');
    counter.textContent = `${chars} / ${MESSAGE_LIMIT}`;
    counter.classList.toggle('is-warning', chars >= COUNTER_WARN_AT);
}

function handleInput() {
    const input = elements.messageInput;
    if (!input) return;

    const value = input.value;
    const chars = countChars(value);

    if (chars > MESSAGE_LIMIT) {
        input.value = Array.from(value).slice(0, MESSAGE_LIMIT).join('');
        if (!state.limitWarned) {
            state.limitWarned = true;
            toast(`Максимум ${MESSAGE_LIMIT} символов в одном сообщении.`, {
                type: 'warn',
                duration: 3500,
            });
        }
    } else if (chars < MESSAGE_LIMIT) {
        state.limitWarned = false;
    }

    updateCounter();
}

function nextRateLimitAt(now = Date.now()) {
    state.sendTimes = state.sendTimes.filter((time) => now - time < RATE.minuteMs);

    const recent = state.sendTimes.filter((time) => now - time < RATE.windowMs);
    let retryAt = 0;

    if (recent.length >= RATE.windowMax) {
        retryAt = Math.max(retryAt, recent[recent.length - RATE.windowMax] + RATE.windowMs);
    }

    if (state.sendTimes.length >= RATE.minuteMax) {
        retryAt = Math.max(
            retryAt,
            state.sendTimes[state.sendTimes.length - RATE.minuteMax] + RATE.minuteMs,
        );
    }

    return retryAt > now ? retryAt : 0;
}

function startCooldown(until) {
    const target = until < 1e12 ? Date.now() + until : until;
    state.cooldownUntil = Math.max(state.cooldownUntil, target);
    applyComposerState();

    const paint = () => {
        const left = state.cooldownUntil - Date.now();
        if (left <= 0) {
            stopCooldown();
            return;
        }

        if (elements.sendButton) {
            elements.sendButton.textContent = `Отправить (${Math.ceil(left / 1000)})`;
        }
    };

    paint();

    if (state.cooldownTimer) return;
    state.cooldownTimer = window.setInterval(paint, 250);
}

function stopCooldown() {
    if (state.cooldownTimer) {
        window.clearInterval(state.cooldownTimer);
        state.cooldownTimer = null;
    }

    state.cooldownUntil = 0;
    if (elements.sendButton) {
        elements.sendButton.textContent = 'Отправить';
    }
    applyComposerState();
}

/* ------------------------------------------------------------------ */
/* Мобильное переключение экранов                                     */
/* ------------------------------------------------------------------ */

function setChatView(open) {
    if (!elements.mainContent) return;

    const changed = elements.mainContent.classList.toggle('is-chat-open', open);
    if (!changed) return;

    if (open) {
        requestAnimationFrame(scrollToBottom);
        return;
    }

    if (elements.messageInput && document.activeElement === elements.messageInput) {
        elements.messageInput.blur();
    }
}

function syncViewportHeight() {
    const root = document.documentElement;
    const viewport = window.visualViewport;

    if (!mobileMedia.matches || !viewport || viewport.scale > 1.01) {
        root.style.removeProperty('--chat-vh');
        return;
    }

    root.style.setProperty('--chat-vh', `${Math.round(viewport.height)}px`);
}

function bindViewportHeight() {
    if (window.visualViewport) {
        window.visualViewport.addEventListener('resize', syncViewportHeight);
        window.visualViewport.addEventListener('scroll', syncViewportHeight);
    }

    if (typeof mobileMedia.addEventListener === 'function') {
        mobileMedia.addEventListener('change', syncViewportHeight);
    } else if (typeof mobileMedia.addListener === 'function') {
        mobileMedia.addListener(syncViewportHeight);
    }

    syncViewportHeight();
}

/* ------------------------------------------------------------------ */
/* Список диалогов                                                    */
/* ------------------------------------------------------------------ */

function sortDialogs() {
    state.dialogs.sort((a, b) => timeValue(b.lastMessageAt) - timeValue(a.lastMessageAt));
}

async function loadDialogs() {
    const userId = state.user.id;

    const { data: memberships, error } = await supabase
        .from('conversation_members')
        .select(`
            conversation_id,
            joined_at,
            conversation:conversations!conversation_members_conversation_id_fkey(
                id, kind, created_at,
                lobby:lobbies!conversations_lobby_id_fkey(title)
            )
        `)
        .eq('profile_id', userId);

    if (error) throw error;

    const rows = (memberships ?? []).filter((row) => row.conversation);
    const conversationIds = rows.map((row) => row.conversation_id);

    if (conversationIds.length === 0) {
        state.dialogs = [];
        renderDialogs();
        return;
    }

    const [membersResult, lastMessagesResult] = await Promise.all([
        supabase
            .from('conversation_members')
            .select(`
                conversation_id, profile_id, last_read_at,
                profile:profiles!conversation_members_profile_id_fkey(
                    id, username, display_name, avatar_url
                )
            `)
            .in('conversation_id', conversationIds),
        supabase
            .from('messages')
            .select('id, conversation_id, sender_id, body, enc_version, created_at')
            .in('conversation_id', conversationIds)
            .order('created_at', { ascending: false })
            .limit(500),
    ]);

    if (membersResult.error) throw membersResult.error;
    if (lastMessagesResult.error) throw lastMessagesResult.error;

    const membersByConversation = new Map();
    for (const member of membersResult.data ?? []) {
        const list = membersByConversation.get(member.conversation_id) ?? [];
        list.push(member);
        membersByConversation.set(member.conversation_id, list);
    }

    const lastMessageByConversation = new Map();
    for (const message of lastMessagesResult.data ?? []) {
        if (!lastMessageByConversation.has(message.conversation_id)) {
            lastMessageByConversation.set(message.conversation_id, message);
        }
    }

    state.dialogs = rows.map((row) => {
        const conversation = row.conversation;
        const isLobby = conversation.kind === 'lobby';
        const members = membersByConversation.get(row.conversation_id) ?? [];
        const otherMember = members.find((member) => member.profile_id !== userId) ?? null;
        const otherProfile = otherMember?.profile ?? null;
        const lastMessage = lastMessageByConversation.get(row.conversation_id) ?? null;

        return {
            id: row.conversation_id,
            kind: conversation.kind,
            peerId: isLobby ? null : (otherMember?.profile_id ?? null),
            peerReadAt: isLobby ? null : (otherMember?.last_read_at ?? null),
            title: isLobby
                ? (conversation.lobby?.title || 'Лобби-чат')
                : displayName(otherProfile),
            avatarUrl: isLobby
                ? DEFAULT_AVATAR
                : (otherProfile?.avatar_url || DEFAULT_AVATAR),
            lastMessage: lastMessage
                ? formatPreview(lastMessage.body, lastMessage.enc_version)
                : '',
            lastMessageAt: lastMessage?.created_at ?? conversation.created_at ?? row.joined_at ?? null,
        };
    });

    sortDialogs();
    renderDialogs();
}

function renderDialogs() {
    if (!elements.friendsList || !elements.dialogTemplate) return;

    for (const node of elements.friendsList.querySelectorAll('.friendBlock')) {
        node.remove();
    }

    if (elements.dialogsEmpty) {
        elements.dialogsEmpty.hidden = state.dialogs.length > 0;
    }

    for (const dialog of state.dialogs) {
        const node = elements.dialogTemplate.content.firstElementChild.cloneNode(true);
        node.dataset.conversationId = dialog.id;
        node.classList.toggle('active', dialog.id === state.activeId);

        const avatar = node.querySelector('.playerAvatar');
        setAvatar(avatar, dialog.avatarUrl);
        if (avatar) {
            avatar.alt = `Аватар ${dialog.title}`;
        }

        node.querySelector('.friendNickname').textContent = dialog.title;
        node.querySelector('.lastMessage').textContent = dialog.lastMessage || 'Пока нет сообщений';

        elements.friendsList.append(node);
    }
}

function highlightDialog(conversationId) {
    if (!elements.friendsList) return;

    for (const node of elements.friendsList.querySelectorAll('.friendBlock')) {
        node.classList.toggle('active', node.dataset.conversationId === conversationId);
    }
}

function updateDialogPreview(conversationId, message) {
    const dialog = state.dialogs.find((item) => item.id === conversationId);
    if (!dialog) return;

    dialog.lastMessage = formatPreview(message.body, message.enc_version);
    dialog.lastMessageAt = message.created_at ?? new Date().toISOString();
    sortDialogs();
    renderDialogs();
}

/* ------------------------------------------------------------------ */
/* Лента сообщений                                                    */
/* ------------------------------------------------------------------ */

function compareMessages(a, b) {
    return timeValue(a.created_at) - timeValue(b.created_at)
        || String(a.id).localeCompare(String(b.id));
}

function addMessageToState(message, peerId) {
    if (!message?.id || state.messagesById.has(message.id)) return false;

    state.messagesById.set(message.id, {
        id: message.id,
        conversation_id: message.conversation_id,
        sender_id: message.sender_id,
        body: String(message.body ?? ''),
        enc_version: Number(message.enc_version ?? 0),
        reply_to_id: message.reply_to_id ?? null,
        created_at: message.created_at ?? new Date().toISOString(),
        peerId,
    });
    return true;
}

async function resolveMessageText(message) {
    // Легаси-сообщения или E2E выключен — возвращаем текст как есть,
    // но никогда не показываем сырой шифротекст.
    if (message.enc_version !== 1) {
        return isEncryptedBody(message.body) ? '[зашифровано]' : String(message.body ?? '');
    }

    if (!state.e2eReady) return '[зашифровано]';

    const peerId = message.peerId ?? state.activePeerId;
    if (!peerId) return '[не удалось расшифровать]';

    try {
        const decrypted = await state.e2e.decryptFor(
            message.conversation_id,
            peerId,
            message,
        );
        return decrypted ?? '[не удалось расшифровать]';
    } catch {
        return '[не удалось расшифровать]';
    }
}

function applyMessageStatus(node, status) {
    const ticks = node.querySelector('.message__ticks');
    if (!ticks) return;

    const isRead = status === 'read';
    ticks.hidden = false;
    ticks.textContent = isRead ? '✓✓' : '✓';
    ticks.classList.toggle('is-read', isRead);

    const label = isRead ? 'Прочитано' : 'Отправлено';
    ticks.title = label;
    ticks.setAttribute('aria-label', label);
}

async function buildMessageNode(message) {
    const node = elements.messageTemplate.content.firstElementChild.cloneNode(true);
    const isOwn = message.sender_id === state.user?.id;

    node.classList.add(isOwn ? 'outgoing' : 'incoming');
    node.dataset.messageId = message.id;

    // Цитата (ответ на сообщение)
    const quoteEl = node.querySelector('.message__quote');
    const quoteAuthor = node.querySelector('.message__quoteAuthor');
    const quoteText = node.querySelector('.message__quoteText');
    const textEl = node.querySelector('.message__text');
    const timeEl = node.querySelector('.message__time');
    const ticksEl = node.querySelector('.message__ticks');
    const replyBtn = node.querySelector('.message__reply');

    const displayText = await resolveMessageText(message);
    const isLocked = displayText === '[зашифровано]'
        || displayText === '[не удалось расшифровать]';

    if (isLocked) {
        textEl.classList.add('is-locked');
    }

    if (message.reply_to_id) {
        const quoted = state.messagesById.get(message.reply_to_id);
        if (quoted) {
            const quotedAuthor = quoted.sender_id === state.user?.id
                ? 'Вы'
                : (state.activeKind === 'direct' ? 'Собеседник' : 'Участник');
            quoteAuthor.textContent = quotedAuthor;
            quoteText.textContent = String(await resolveMessageText(quoted)).slice(0, 120);
        } else {
            quoteAuthor.textContent = 'Сообщение';
            quoteText.textContent = '[неизвестное сообщение]';
        }
        quoteEl.hidden = false;
    } else {
        quoteEl.hidden = true;
    }

    textEl.textContent = displayText;
    timeEl.textContent = formatTime(message.created_at);

    // Подтверждения только для своих сообщений в личных диалогах:
    // ✓ отправлено, ✓✓ прочитано. В лобби-чате отметок прочтения нет.
    if (isOwn && state.activeKind === 'direct') {
        applyMessageStatus(node, state.messageStatus.get(message.id) ?? 'sent');
    } else if (ticksEl) {
        ticksEl.hidden = true;
    }

    replyBtn.addEventListener('click', () => {
        void setReplyTarget(message);
    });

    return node;
}

function updateMessagesEmpty() {
    if (!elements.messagesEmpty) return;

    const hasMessages = state.messagesById.size > 0;
    elements.messagesEmpty.hidden = hasMessages;

    if (!hasMessages) {
        elements.messagesEmpty.textContent = state.activeId
            ? 'Напишите первое сообщение'
            : 'Выберите диалог из списка';
    }
}

function scrollToBottom() {
    if (!elements.chatMessages) return;
    elements.chatMessages.scrollTop = elements.chatMessages.scrollHeight;
}

async function renderFeed() {
    if (!elements.chatMessages || !elements.messageTemplate) return;

    const messages = [...state.messagesById.values()].sort(compareMessages);
    const nodes = [];
    for (const message of messages) {
        nodes.push(await buildMessageNode(message));
    }

    for (const node of elements.chatMessages.querySelectorAll('.message')) {
        node.remove();
    }

    const fragment = document.createDocumentFragment();
    for (const node of nodes) {
        fragment.append(node);
    }
    elements.chatMessages.append(fragment);

    // Сообщения, пришедшие по realtime во время сборки, могли не попасть
    // в снимок — добавляем их в конец, чтобы ничего не потерять.
    const rendered = new Set(messages.map((message) => message.id));
    const lateMessages = [...state.messagesById.values()]
        .filter((message) => !rendered.has(message.id))
        .sort(compareMessages);

    for (const message of lateMessages) {
        elements.chatMessages.append(await buildMessageNode(message));
    }

    updateMessagesEmpty();
    scrollToBottom();
}

async function appendMessageNode(message) {
    if (!elements.chatMessages || !elements.messageTemplate) return;

    elements.chatMessages.append(await buildMessageNode(message));
    updateMessagesEmpty();
    scrollToBottom();
}

/* ------------------------------------------------------------------ */
/* Подтверждения прочтения                                            */
/* ------------------------------------------------------------------ */

function computeOwnStatuses(conversationId, readAt) {
    if (!conversationId || !readAt || !state.user) return;

    const readTime = timeValue(readAt);
    if (!readTime) return;

    for (const [messageId, message] of state.messagesById) {
        if (message.sender_id !== state.user.id) continue;
        if (message.conversation_id !== conversationId) continue;

        if (timeValue(message.created_at) <= readTime) {
            state.messageStatus.set(messageId, 'read');
        } else if (!state.messageStatus.has(messageId)) {
            state.messageStatus.set(messageId, 'sent');
        }
    }
}

function applyPeerReadState(conversationId, readAt) {
    if (!conversationId || !readAt || !state.user) return;

    state.peerReadAt.set(conversationId, readAt);

    const dialog = state.dialogs.find((item) => item.id === conversationId);
    if (dialog) {
        dialog.peerReadAt = readAt;
    }

    computeOwnStatuses(conversationId, readAt);

    if (conversationId !== state.activeId || !elements.chatMessages) return;

    for (const node of elements.chatMessages.querySelectorAll('.message.outgoing')) {
        const message = state.messagesById.get(node.dataset.messageId);
        if (!message) continue;
        applyMessageStatus(node, state.messageStatus.get(message.id) ?? 'sent');
    }
}

async function markRead(conversationId = state.activeId) {
    if (!conversationId || !state.user) return;
    if (document.visibilityState !== 'visible') return;

    try {
        const { error } = await supabase.rpc('mark_conversation_read', {
            p_conversation_id: conversationId,
        });

        if (error) throw error;
    } catch (error) {
        console.warn('[chat] Не удалось обновить last_read_at:', error);
    }
}

/* ------------------------------------------------------------------ */
/* Realtime                                                           */
/* ------------------------------------------------------------------ */

async function stopRealtime() {
    if (!state.channel) return;

    const channel = state.channel;
    state.channel = null;

    try {
        await supabase.removeChannel(channel);
    } catch (error) {
        console.warn('[chat] Не удалось отписаться от realtime-канала:', error);
    }
}

async function handleRealtimeMessage(conversationId, payload) {
    try {
        if (state.activeId !== conversationId) return;

        const message = payload?.new;
        if (!message?.id) return;

        if (addMessageToState(message, state.activePeerId)) {
            const stored = state.messagesById.get(message.id);
            if (stored) {
                await appendMessageNode(stored);
            }
        }

        updateDialogPreview(conversationId, message);

        if (message.sender_id !== state.user?.id) {
            void markRead(conversationId);
        }
    } catch (error) {
        console.error('[chat] Ошибка обработки realtime-сообщения:', error);
    }
}

function handleRealtimeRead(conversationId, payload) {
    if (state.activeKind !== 'direct') return;

    const record = payload?.new;
    if (!record || record.profile_id === state.user?.id) return;

    const readAt = record.last_read_at;
    if (!readAt) return;

    applyPeerReadState(conversationId, readAt);
}

function startRealtime(conversationId) {
    const channel = supabase
        .channel(`messages-${conversationId}-${Date.now()}`)
        .on(
            'postgres_changes',
            {
                event: 'INSERT',
                schema: 'public',
                table: 'messages',
                filter: `conversation_id=eq.${conversationId}`,
            },
            (payload) => {
                // Колбэк realtime синхронный: async-обработчик запускаем отдельно,
                // иначе await здесь — синтаксическая ошибка.
                void handleRealtimeMessage(conversationId, payload);
            },
        )
        .on(
            'postgres_changes',
            {
                event: 'UPDATE',
                schema: 'public',
                table: 'conversation_members',
                filter: `conversation_id=eq.${conversationId}`,
            },
            (payload) => {
                handleRealtimeRead(conversationId, payload);
            },
        )
        .subscribe((status) => {
            if (status === 'CHANNEL_ERROR') {
                console.warn('[chat] Ошибка realtime-канала для диалога', conversationId);
            }
        });

    state.channel = channel;
}

/* ------------------------------------------------------------------ */
/* Ответ на сообщение                                                 */
/* ------------------------------------------------------------------ */

async function setReplyTarget(message) {
    const conversationId = state.activeId;
    const author = message.sender_id === state.user?.id
        ? 'Вы'
        : (state.activeKind === 'direct' ? 'Собеседник' : 'Участник');
    const text = await resolveMessageText(message);

    // Диалог могли переключить, пока сообщение расшифровывалось.
    if (state.activeId !== conversationId) return;

    state.replyTarget = {
        id: message.id,
        author,
        text: String(text ?? '').slice(0, 200),
    };

    if (elements.replyBarAuthor) {
        elements.replyBarAuthor.textContent = state.replyTarget.author;
    }
    if (elements.replyBarText) {
        elements.replyBarText.textContent = state.replyTarget.text;
    }
    if (elements.replyBar) {
        elements.replyBar.hidden = false;
    }

    if (elements.messageInput && !elements.messageInput.disabled) {
        elements.messageInput.focus();
    }
}

function clearReplyTarget() {
    state.replyTarget = null;
    if (elements.replyBar) {
        elements.replyBar.hidden = true;
    }
}

/* ------------------------------------------------------------------ */
/* Выбор диалога                                                      */
/* ------------------------------------------------------------------ */

function updateUrl(conversationId) {
    try {
        const url = new URL(window.location.href);
        url.searchParams.set('conversation', conversationId);
        window.history.replaceState({}, '', url);
    } catch (error) {
        console.warn('[chat] Не удалось обновить адрес страницы:', error);
    }
}

async function fetchPeerReadAt(conversationId) {
    const { data, error } = await supabase
        .from('conversation_members')
        .select('profile_id, last_read_at')
        .eq('conversation_id', conversationId);

    if (error) {
        console.warn('[chat] Не удалось получить отметку прочтения собеседника:', error);
        return null;
    }

    const peer = (data ?? []).find((row) => row.profile_id !== state.user.id);
    return peer?.last_read_at ?? null;
}

async function selectConversation(conversationId) {
    const dialog = state.dialogs.find((item) => item.id === conversationId);
    if (!dialog) return;

    setChatView(true);

    const token = ++state.loadToken;

    await stopRealtime();

    if (token !== state.loadToken) return;

    state.activeId = conversationId;
    state.activeKind = dialog.kind;
    state.activePeerId = dialog.kind === 'direct' ? (dialog.peerId ?? null) : null;
    state.messagesById = new Map();
    state.messageStatus.clear();
    state.peerReadAt.delete(conversationId);
    clearReplyTarget();
    await renderFeed();
    highlightDialog(conversationId);
    updateUrl(conversationId);
    updateE2EUI();
    applyComposerState();

    if (elements.chatHeader) {
        elements.chatHeader.textContent = dialog.title;
    }

    startRealtime(conversationId);

    // Ключ собеседника обновляем параллельно с историей, чтобы не задерживать
    // отрисовку сообщений (форс-обновление подхватывает сброс ключа у собеседника).
    const peerKeyPromise = (dialog.kind === 'direct' && state.e2eReady && state.activePeerId)
        ? state.e2e.refreshPeerKey(state.activePeerId).catch(() => null)
        : Promise.resolve(null);

    try {
        const [historyResult, peerReadAt, peerKey] = await Promise.all([
            supabase
                .from('messages')
                .select('id, conversation_id, sender_id, body, enc_version, reply_to_id, created_at')
                .eq('conversation_id', conversationId)
                .order('created_at', { ascending: false })
                .limit(200),
            dialog.kind === 'direct' ? fetchPeerReadAt(conversationId) : Promise.resolve(null),
            peerKeyPromise,
        ]);

        if (historyResult.error) throw historyResult.error;
        if (token !== state.loadToken || state.activeId !== conversationId) return;

        if (dialog.kind === 'direct' && state.e2eReady && state.activePeerId && !peerKey) {
            toast(
                'Собеседник ещё не открыл чат после включения шифрования. ' +
                'Попросите его открыть любой диалог — ключи обменяются автоматически.',
                { type: 'warn', duration: 6000 },
            );
        }

        for (const message of historyResult.data ?? []) {
            addMessageToState(message, state.activePeerId);
        }

        if (dialog.kind === 'direct') {
            state.peerReadAt.set(conversationId, peerReadAt);
            dialog.peerReadAt = peerReadAt;
            computeOwnStatuses(conversationId, peerReadAt);
        }

        await renderFeed();
        void markRead(conversationId);
    } catch (error) {
        if (token !== state.loadToken) return;

        console.error('[chat] Не удалось загрузить сообщения:', error);
        toast('Не удалось загрузить сообщения. Обновите страницу.', {
            type: 'error',
            duration: 5000,
        });
    }
}

/* ------------------------------------------------------------------ */
/* Отправка сообщения                                                 */
/* ------------------------------------------------------------------ */

function describeSendError(error) {
    const message = String(error?.message ?? '');

    if (message.includes('flock:rate_limited')) {
        return {
            text: 'Слишком часто. Подождите несколько секунд и попробуйте снова.',
            cooldownMs: RATE_COOLDOWN_MS,
        };
    }

    if (message.includes('flock:message_too_long') || error?.code === '23514') {
        return { text: `Сообщение слишком длинное (максимум ${MESSAGE_LIMIT} символов).` };
    }

    if (message.includes('flock:message_empty')) {
        return { text: 'Нельзя отправить пустое сообщение.' };
    }

    if (message.includes('flock:invalid_reply')) {
        return { text: 'Не удалось ответить на это сообщение.' };
    }

    if (message.includes('flock:invalid_envelope')) {
        return { text: 'Не удалось отправить сообщение: повреждён шифрованный конверт. Обновите страницу.' };
    }

    if (error?.code === 'e2e_no_peer_key') {
        return {
            text: 'Собеседник ещё не открыл чат после включения шифрования. ' +
                'Попросите его открыть любой диалог — ключи обменяются автоматически.',
        };
    }

    if (error?.code === 'e2e_unavailable') {
        return { text: 'Шифрование недоступно. Сбросьте ключ или повторите попытку.' };
    }

    return { text: 'Не удалось отправить сообщение. Попробуйте ещё раз.' };
}

async function handleSend(event) {
    event.preventDefault();

    if (!state.activeId || !state.user || state.sending) return;
    if (state.cooldownUntil > Date.now()) return;

    const body = normalizeBody(elements.messageInput?.value);
    if (!body) return;

    // В личных диалогах без рабочего ключа отправка запрещена (fail-closed).
    if (state.activeKind === 'direct' && !state.e2eReady) {
        toast('Шифрование недоступно. Сбросьте ключ или повторите попытку.', {
            type: 'error',
            duration: 4000,
        });
        return;
    }

    // Мягкий клиентский лимит: не отправляем заведомо лишнее.
    const retryAt = nextRateLimitAt();
    if (retryAt) {
        startCooldown(retryAt);
        toast('Слишком часто. Подождите несколько секунд.', {
            type: 'warn',
            duration: 4000,
        });
        return;
    }

    state.sending = true;
    applyComposerState();

    const messageId = crypto.randomUUID?.() ?? String(Date.now());
    const now = new Date().toISOString();

    try {
        let insertBody = body;
        let encVersion = 0;

        if (state.activeKind === 'direct') {
            if (!state.e2e || !state.activePeerId) {
                throw chatError('e2e_unavailable', 'Ключ шифрования недоступен.');
            }

            const payload = {
                conversationId: state.activeId,
                senderId: state.user.id,
                messageId,
                text: body,
            };

            let encrypted = await state.e2e.encryptFor(
                state.activeId,
                state.activePeerId,
                payload,
            );

            if (!encrypted) {
                // Ключ собеседника мог появиться или смениться — обновляем.
                await state.e2e.refreshPeerKey(state.activePeerId);
                encrypted = await state.e2e.encryptFor(
                    state.activeId,
                    state.activePeerId,
                    payload,
                );
            }

            if (!encrypted) {
                throw chatError(
                    'e2e_no_peer_key',
                    'Ключ собеседника недоступен.',
                );
            }

            insertBody = encrypted;
            encVersion = 1;
        }

        const { data, error } = await supabase
            .from('messages')
            .insert({
                id: messageId,
                conversation_id: state.activeId,
                sender_id: state.user.id,
                body: insertBody,
                enc_version: encVersion,
                reply_to_id: state.replyTarget?.id ?? null,
            })
            .select('id, conversation_id, sender_id, body, enc_version, reply_to_id, created_at')
            .single();

        if (error) throw error;

        if (elements.messageInput) {
            elements.messageInput.value = '';
        }
        state.limitWarned = false;
        updateCounter();
        clearReplyTarget();

        state.sendTimes.push(Date.now());
        state.messageStatus.set(data.id, 'sent');

        const inserted = {
            id: data.id,
            conversation_id: data.conversation_id,
            sender_id: data.sender_id,
            body: data.body,
            enc_version: Number(data.enc_version ?? 0),
            reply_to_id: data.reply_to_id ?? null,
            created_at: data.created_at ?? now,
            peerId: state.activeKind === 'direct' ? state.activePeerId : null,
        };

        if (addMessageToState(inserted, inserted.peerId)) {
            await appendMessageNode(inserted);
        }

        updateDialogPreview(data.conversation_id, inserted);
        scrollToBottom();
    } catch (error) {
        console.error('[chat] Не удалось отправить сообщение:', error);

        const info = describeSendError(error);
        toast(info.text, {
            type: 'error',
            duration: info.cooldownMs ? 4000 : 5000,
        });

        if (info.cooldownMs) {
            startCooldown(info.cooldownMs);
        }
    } finally {
        state.sending = false;
        applyComposerState();
        if (state.activeId) {
            elements.messageInput?.focus();
        }
    }
}

/* ------------------------------------------------------------------ */
/* Инициализация                                                      */
/* ------------------------------------------------------------------ */

function bindE2EActions() {
    elements.keyReset?.addEventListener('click', () => {
        void handleKeyReset();
    });
    elements.keyRetry?.addEventListener('click', () => {
        void handleKeyRetry();
    });
}

function bindEvents() {
    elements.friendsList?.addEventListener('click', (event) => {
        const block = event.target.closest('.friendBlock');
        if (!block) return;

        const conversationId = block.dataset.conversationId;
        if (!conversationId) return;

        if (conversationId === state.activeId) {
            setChatView(true);
            return;
        }

        void selectConversation(conversationId);
    });

    elements.chatBack?.addEventListener('click', () => {
        setChatView(false);
    });

    elements.chatForm?.addEventListener('submit', handleSend);
    elements.messageInput?.addEventListener('input', handleInput);

    elements.replyCancel?.addEventListener('click', () => {
        clearReplyTarget();
        if (elements.messageInput && !elements.messageInput.disabled) {
            elements.messageInput.focus();
        }
    });

    document.addEventListener('visibilitychange', () => {
        if (document.visibilityState === 'visible' && state.activeId) {
            void markRead(state.activeId);
        }
    });

    window.addEventListener('focus', () => {
        if (state.activeId) {
            void markRead(state.activeId);
        }
    });

    window.addEventListener('pagehide', () => {
        stopCooldown();
        void stopRealtime();
    });
}

async function initChat(session) {
    if (!isSupabaseConfigured()) {
        toast('Supabase не настроен. Заполните js/config.js.', {
            type: 'error',
            duration: 5000,
        });
        return;
    }

    state.user = session.user;
    bindEvents();
    bindE2EActions();
    bindViewportHeight();
    applyComposerState();

    const [, dialogsResult] = await Promise.allSettled([initE2E(), loadDialogs()]);

    if (dialogsResult.status === 'rejected') {
        console.error('[chat] Не удалось загрузить диалоги:', dialogsResult.reason);
        toast('Не удалось загрузить диалоги. Обновите страницу.', {
            type: 'error',
            duration: 5000,
        });

        if (elements.dialogsEmpty) {
            elements.dialogsEmpty.textContent = 'Не удалось загрузить диалоги';
            elements.dialogsEmpty.hidden = false;
        }
    }

    const requestedId = new URLSearchParams(window.location.search).get('conversation');
    const requestedDialog = state.dialogs.find((dialog) => dialog.id === requestedId) ?? null;
    const fallbackDialog = mobileMedia.matches ? null : (state.dialogs[0] ?? null);
    const target = requestedDialog ?? fallbackDialog;

    if (target) {
        await selectConversation(target.id);
        return;
    }

    state.activeId = null;
    state.activeKind = null;
    state.activePeerId = null;
    setChatView(false);
    updateE2EUI();
    applyComposerState();
    updateMessagesEmpty();

    if (elements.chatHeader) {
        elements.chatHeader.textContent = 'Flock Chat';
    }
}

// Без активной сессии guard перенаправит на loginPage.html?next=flockChat.html.
const session = await guardAuthenticatedPage();

if (session) {
    try {
        await initChat(session);
    } catch (error) {
        console.error('[chat] Не удалось инициализировать чат:', error);
        toast('Не удалось открыть чат. Обновите страницу.', {
            type: 'error',
            duration: 5000,
        });
    }
}
