/**
 * Хранилище ключей Flock Chat.
 *
 * - Личный ключ аккаунта лежит только в IndexedDB этого браузера.
 * - Публичный ключ публикуется в public.profile_keys (его читают собеседники).
 * - Ключи диалогов выводятся заново из пары ключей и кешируются в памяти.
 *
 * Статусы:
 *   ready  — ключ есть, можно шифровать и расшифровывать;
 *   locked — в БД есть другой ключ (другой браузер/устройство или сброс),
 *            расшифровка невозможна до «сброса ключа» пользователем;
 *   off    — миграция 0004 не применена или WebCrypto недоступен;
 *            чат работает в легаси-режиме без E2E;
 *   error  — техническая ошибка (нет IndexedDB, не удалось опубликовать ключ).
 */

import {
    createIdentity,
    identityFromStorage,
    deriveConversationKey,
    encryptText,
    decryptText,
    selfTest,
} from './crypto.js';

const DB_NAME = 'flock-e2e';
const DB_VERSION = 1;
const STORE = 'identity';
const PEER_KEY_TTL = 60_000;

let dbPromise = null;

function openDb() {
    if (dbPromise) return dbPromise;

    dbPromise = new Promise((resolve, reject) => {
        if (!globalThis.indexedDB) {
            reject(new Error('IndexedDB недоступен.'));
            return;
        }

        const request = globalThis.indexedDB.open(DB_NAME, DB_VERSION);

        request.onupgradeneeded = () => {
            const db = request.result;
            if (!db.objectStoreNames.contains(STORE)) {
                db.createObjectStore(STORE, { keyPath: 'userId' });
            }
        };
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error ?? new Error('Ошибка IndexedDB.'));
        request.onblocked = () => reject(new Error('IndexedDB заблокирован другой вкладкой.'));
    }).catch((error) => {
        dbPromise = null;
        throw error;
    });

    return dbPromise;
}

function runStore(mode, action) {
    return openDb().then((db) => new Promise((resolve, reject) => {
        let transaction;

        try {
            transaction = db.transaction(STORE, mode);
        } catch (error) {
            reject(error);
            return;
        }

        const store = transaction.objectStore(STORE);
        let request;

        try {
            request = action(store);
        } catch (error) {
            reject(error);
            return;
        }

        transaction.oncomplete = () => resolve(request?.result ?? null);
        transaction.onerror = () => reject(transaction.error ?? new Error('Ошибка IndexedDB.'));
        transaction.onabort = () => reject(transaction.error ?? new Error('Операция отменена.'));
    }));
}

async function readLocalIdentity(userId) {
    try {
        return await runStore('readonly', (store) => store.get(userId));
    } catch (error) {
        console.warn('[e2e] Не удалось прочитать локальный ключ:', error);
        return null;
    }
}

async function saveLocalIdentity(record) {
    try {
        await runStore('readwrite', (store) => store.put(record));
        return true;
    } catch (error) {
        console.warn('[e2e] Не удалось сохранить локальный ключ:', error);
        return false;
    }
}

async function removeLocalIdentity(userId) {
    try {
        await runStore('readwrite', (store) => store.delete(userId));
    } catch (error) {
        console.warn('[e2e] Не удалось удалить локальный ключ:', error);
    }
}

/**
 * @param {import('@supabase/supabase-js').SupabaseClient} supabase
 * @param {string} userId
 */
export async function createKeyring(supabase, userId) {
    const keyring = {
        status: 'init',
        reason: null,

        _identity: null,
        _peerKeys: new Map(),
        _conversationKeys: new Map(),

        async init() {
            this.status = 'off';
            this.reason = null;

            const supported = await selfTest();
            if (!supported) {
                this.reason = 'unsupported';
                return this.status;
            }

            const published = await readPublished();
            if (!published.ok) {
                // Отличаем «таблицы ещё нет» от сетевой/временной ошибки:
                // в первом случае это не настроенный сервер, во втором — сбой,
                // который можно повторить.
                this.status = published.reason === 'network' ? 'error' : 'off';
                this.reason = published.reason;
                return this.status;
            }

            const local = await readLocalIdentity(userId);

            if (!local && !published.key) {
                const created = await createIdentity();
                const record = {
                    userId,
                    publicKey: created.publicKey,
                    privateJwk: created.privateJwk,
                    createdAt: new Date().toISOString(),
                };

                const saved = await saveLocalIdentity(record);
                if (!saved) {
                    this.reason = 'storage-unavailable';
                    return this.status;
                }

                const stored = await ensurePublished(record.publicKey);
                if (stored !== record.publicKey) {
                    if (stored) {
                        // Параллельная вкладка успела опубликовать другой ключ:
                        // своя локальная запись больше не нужна, иначе сброс
                        // ключа будет путаться между двумя парами.
                        await removeLocalIdentity(userId);
                        this.status = 'locked';
                        this.reason = 'key-mismatch';
                    } else {
                        this.status = 'error';
                        this.reason = 'publish-failed';
                    }
                    return this.status;
                }

                this._identity = await identityFromStorage(record);
                this.status = 'ready';
                return this.status;
            }

            if (!local && published.key) {
                // Браузер новый или локальные данные очищены: приватного ключа
                // нет, расшифровать историю нечем.
                this.status = 'locked';
                this.reason = 'no-local-key';
                return this.status;
            }

            if (local && published.key && published.key !== local.publicKey) {
                this.status = 'locked';
                this.reason = 'key-mismatch';
                return this.status;
            }

            if (local && !published.key) {
                const stored = await ensurePublished(local.publicKey);
                if (stored !== local.publicKey) {
                    this.status = stored ? 'locked' : 'error';
                    this.reason = stored ? 'key-mismatch' : 'publish-failed';
                    return this.status;
                }
            }

            try {
                this._identity = await identityFromStorage(local);
            } catch (error) {
                console.warn('[e2e] Локальный ключ не читается:', error);
                this.status = 'locked';
                this.reason = 'broken-local-key';
                return this.status;
            }

            this.status = 'ready';
            return this.status;
        },

        async reset() {
            const { error } = await supabase
                .from('profile_keys')
                .delete()
                .eq('profile_id', userId);

            if (error) throw error;

            await removeLocalIdentity(userId);
            this._identity = null;
            this._peerKeys.clear();
            this._conversationKeys.clear();

            return this.init();
        },

        peekPeerKey(profileId) {
            if (!profileId) return null;
            return this._peerKeys.get(profileId)?.key ?? null;
        },

        async getPeerKey(profileId, { force = false } = {}) {
            if (!profileId) return null;

            const cached = this._peerKeys.get(profileId);
            if (!force && cached && Date.now() - cached.at < PEER_KEY_TTL) {
                return cached.key;
            }

            const { data, error } = await supabase
                .from('profile_keys')
                .select('public_key')
                .eq('profile_id', profileId)
                .maybeSingle();

            if (error) {
                console.warn('[e2e] Не удалось получить ключ собеседника:', error);
                return cached?.key ?? null;
            }

            const key = data?.public_key ?? null;

            if (key) {
                this._peerKeys.set(profileId, { key, at: Date.now() });
            } else {
                // Не кешируем отсутствие ключа: собеседник мог только что
                // открыть чат и опубликовать его.
                this._peerKeys.delete(profileId);
            }

            return key;
        },

        /**
         * Принудительно обновляет ключ собеседника (например, после его сброса)
         * и сбрасывает производные ключи диалога, если ключ изменился.
         */
        async refreshPeerKey(profileId) {
            if (!profileId) return null;

            const before = this._peerKeys.get(profileId)?.key ?? null;
            const key = await this.getPeerKey(profileId, { force: true });

            if (before !== key) {
                this._conversationKeys.clear();
            }

            return key;
        },

        async getConversationKey(conversationId, peerId) {
            if (this.status !== 'ready' || !this._identity || !conversationId || !peerId) {
                return null;
            }

            const peerKey = await this.getPeerKey(peerId);
            if (!peerKey) return null;

            const cacheId = `${conversationId}|${peerId}|${peerKey.slice(-24)}`;
            const cached = this._conversationKeys.get(cacheId);
            if (cached) return cached;

            try {
                const key = await deriveConversationKey(this._identity, peerKey, conversationId);
                this._conversationKeys.set(cacheId, key);
                return key;
            } catch (error) {
                console.warn('[e2e] Не удалось вывести ключ диалога:', error);
                return null;
            }
        },

        async encryptFor(conversationId, peerId, payload) {
            const key = await this.getConversationKey(conversationId, peerId);
            if (!key) return null;

            try {
                return await encryptText(key, payload);
            } catch (error) {
                console.warn('[e2e] Не удалось зашифровать сообщение:', error);
                return null;
            }
        },

        async decryptFor(conversationId, peerId, message) {
            const key = await this.getConversationKey(conversationId, peerId);
            if (!key) return null;

            try {
                return await decryptText(key, {
                    conversationId,
                    senderId: message.sender_id,
                    messageId: message.id,
                    body: message.body,
                });
            } catch {
                // Подмена AAD, чужой ключ или повреждённый шифротекст.
                return null;
            }
        },
    };

    async function readPublished() {
        const { data, error } = await supabase
            .from('profile_keys')
            .select('public_key')
            .eq('profile_id', userId)
            .maybeSingle();

        if (error) {
            const code = String(error.code ?? '');
            const message = String(error.message ?? '');
            const missingTable = code === '42P01'
                || code === 'PGRST205'
                || /could not find the table|does not exist/i.test(message);

            return {
                ok: false,
                key: null,
                reason: missingTable ? 'missing-schema' : 'network',
            };
        }

        return { ok: true, key: data?.public_key ?? null, reason: null };
    }

    async function ensurePublished(publicKey) {
        const { error } = await supabase
            .from('profile_keys')
            .insert({ profile_id: userId, public_key: publicKey });

        // 23505 = ключ уже опубликован (в т.ч. другой вкладкой).
        if (error && error.code !== '23505') {
            console.warn('[e2e] Не удалось опубликовать ключ:', error);
            return null;
        }

        const published = await readPublished();
        return published.ok ? published.key : null;
    }

    await keyring.init();
    return keyring;
}
