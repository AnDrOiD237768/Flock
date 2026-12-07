/**
 * Криптография Flock Chat (сквозное шифрование, WebCrypto).
 *
 * Схема (статический ECDH, как в простых E2E-мессенджерах):
 *   - у аккаунта есть пара ключей ECDH P-256 (приватный не покидает браузер);
 *   - общий секрет диалога = ECDH(мой приватный, публичный ключ собеседника),
 *     из него через HKDF(SHA-256, salt = conversation_id) выводится ключ AES-256-GCM;
 *   - текст сообщения шифруется AES-GCM с AAD, связывающим диалог, автора и id
 *     сообщения: переклеить шифротекст в другое сообщение или диалог нельзя;
 *   - конверт в БД: `e2e1:<base64 iv>:<base64 ciphertext>`.
 *
 * Модуль не зависит от Supabase и от DOM — только WebCrypto (secure context).
 * Модель угроз и ограничения описаны в AGENTS.md.
 */

const ENVELOPE_VERSION = 'e2e1';
const CURVE = { name: 'ECDH', namedCurve: 'P-256' };
const AES = { name: 'AES-GCM', length: 256 };
const HKDF_INFO = 'flock-e2e-v1';
const IV_BYTES = 12;

const encoder = new TextEncoder();
const decoder = new TextDecoder();

/* ------------------------------------------------------------------ */
/* Base64                                                              */
/* ------------------------------------------------------------------ */

export function bytesToBase64(bytes) {
    const chunk = 0x8000;
    let binary = '';

    for (let offset = 0; offset < bytes.length; offset += chunk) {
        binary += String.fromCharCode(...bytes.subarray(offset, offset + chunk));
    }

    return btoa(binary);
}

export function base64ToBytes(value) {
    const binary = atob(String(value ?? ''));
    const bytes = new Uint8Array(binary.length);

    for (let index = 0; index < binary.length; index += 1) {
        bytes[index] = binary.charCodeAt(index);
    }

    return bytes;
}

/* ------------------------------------------------------------------ */
/* Ключи                                                               */
/* ------------------------------------------------------------------ */

function requireWebCrypto() {
    if (!globalThis.crypto?.subtle) {
        throw new Error('WebCrypto недоступен (нужен HTTPS/localhost).');
    }

    return globalThis.crypto;
}

/**
 * Генерирует новую пару ключей аккаунта.
 * Возвращает публичный ключ (SPKI, base64) и приватный в JWK для локального
 * хранения в IndexedDB.
 */
export async function createIdentity() {
    const cryptoApi = requireWebCrypto();
    const pair = await cryptoApi.subtle.generateKey(CURVE, true, ['deriveBits']);
    const spki = await cryptoApi.subtle.exportKey('spki', pair.publicKey);
    const privateJwk = await cryptoApi.subtle.exportKey('jwk', pair.privateKey);

    return {
        publicKey: bytesToBase64(new Uint8Array(spki)),
        privateJwk,
    };
}

/**
 * Восстанавливает рабочую пару из локальной записи.
 * privateKey создаётся неизвлекаемым и живёт только в памяти.
 */
export async function identityFromStorage(record) {
    const cryptoApi = requireWebCrypto();

    if (!record?.publicKey || !record?.privateJwk) {
        throw new Error('Локальный ключ повреждён.');
    }

    const privateKey = await cryptoApi.subtle.importKey(
        'jwk',
        record.privateJwk,
        CURVE,
        false,
        ['deriveBits'],
    );

    return { publicKey: record.publicKey, privateKey };
}

/**
 * Выводит ключ диалога из своей пары и публичного ключа собеседника.
 * Обе стороны получают одинаковый AES-ключ.
 */
export async function deriveConversationKey(identity, peerPublicKeyBase64, conversationId) {
    const cryptoApi = requireWebCrypto();

    const peerKey = await cryptoApi.subtle.importKey(
        'spki',
        base64ToBytes(peerPublicKeyBase64),
        CURVE,
        false,
        [],
    );

    const sharedBits = await cryptoApi.subtle.deriveBits(
        { name: 'ECDH', public: peerKey },
        identity.privateKey,
        256,
    );

    const hkdfKey = await cryptoApi.subtle.importKey(
        'raw',
        sharedBits,
        'HKDF',
        false,
        ['deriveKey'],
    );

    return cryptoApi.subtle.deriveKey(
        {
            name: 'HKDF',
            hash: 'SHA-256',
            salt: encoder.encode(`flock-e2e-conversation:${conversationId}`),
            info: encoder.encode(HKDF_INFO),
        },
        hkdfKey,
        AES,
        false,
        ['encrypt', 'decrypt'],
    );
}

/* ------------------------------------------------------------------ */
/* Сообщения                                                           */
/* ------------------------------------------------------------------ */

function messageAad({ conversationId, senderId, messageId }) {
    return encoder.encode(`msg|${conversationId}|${senderId}|${messageId}`);
}

export function isEncryptedBody(value) {
    return typeof value === 'string' && value.startsWith(`${ENVELOPE_VERSION}:`);
}

export async function encryptText(key, { conversationId, senderId, messageId, text }) {
    const cryptoApi = requireWebCrypto();
    const iv = cryptoApi.getRandomValues(new Uint8Array(IV_BYTES));

    const ciphertext = await cryptoApi.subtle.encrypt(
        {
            name: AES.name,
            iv,
            additionalData: messageAad({ conversationId, senderId, messageId }),
            tagLength: 128,
        },
        key,
        encoder.encode(String(text ?? '')),
    );

    return [
        ENVELOPE_VERSION,
        bytesToBase64(iv),
        bytesToBase64(new Uint8Array(ciphertext)),
    ].join(':');
}

export async function decryptText(key, { conversationId, senderId, messageId, body }) {
    const cryptoApi = requireWebCrypto();
    const parts = String(body ?? '').split(':');

    if (parts.length !== 3 || parts[0] !== ENVELOPE_VERSION) {
        throw new Error('Неизвестный формат шифротекста.');
    }

    const iv = base64ToBytes(parts[1]);
    const ciphertext = base64ToBytes(parts[2]);

    if (iv.length !== IV_BYTES || ciphertext.length === 0) {
        throw new Error('Повреждённый шифротекст.');
    }

    const plaintext = await cryptoApi.subtle.decrypt(
        {
            name: AES.name,
            iv,
            additionalData: messageAad({ conversationId, senderId, messageId }),
            tagLength: 128,
        },
        key,
        ciphertext,
    );

    return decoder.decode(plaintext);
}

/* ------------------------------------------------------------------ */
/* Самопроверка                                                        */
/* ------------------------------------------------------------------ */

/**
 * Прогоняет полный сценарий на временных ключах: вывод общего секрета с двух
 * сторон, шифрование, расшифровку и отказ при подмене AAD. Если браузер не
 * поддерживает WebCrypto/HKDF, E2E отключается (чат продолжит работать).
 */
export async function selfTest() {
    try {
        const alice = await createIdentity();
        const bob = await createIdentity();

        const aliceIdentity = await identityFromStorage(alice);
        const bobIdentity = await identityFromStorage(bob);

        const aliceKey = await deriveConversationKey(aliceIdentity, bob.publicKey, 'self-test');
        const bobKey = await deriveConversationKey(bobIdentity, alice.publicKey, 'self-test');

        const payload = {
            conversationId: 'self-test',
            senderId: 'alice',
            messageId: 'message-1',
            text: 'привет, Flock',
        };

        const body = await encryptText(aliceKey, payload);
        const decrypted = await decryptText(bobKey, { ...payload, body });

        if (decrypted !== payload.text) return false;

        let tamperedRejected = false;
        try {
            await decryptText(bobKey, { ...payload, messageId: 'message-2', body });
        } catch {
            tamperedRejected = true;
        }

        return tamperedRejected;
    } catch (error) {
        console.error('[crypto] Самопроверка не прошла:', error);
        return false;
    }
}
