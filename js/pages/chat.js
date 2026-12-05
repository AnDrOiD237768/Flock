import '../bootstrap.js';
import { guardAuthenticatedPage } from '../lib/guards.js';

// Без активной сессии guard перенаправит на loginPage.html?next=flockChat.html.
const session = await guardAuthenticatedPage();

if (session) {
    // Чат. Логика появится на этапе 7.
}
