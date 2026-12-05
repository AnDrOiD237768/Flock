import '../bootstrap.js';
import { guardAuthenticatedPage } from '../lib/guards.js';

// Без активной сессии guard перенаправит на loginPage.html?next=friendsPage.html.
const session = await guardAuthenticatedPage();

if (session) {
    // Друзья и заявки. Логика появится на этапе 6.
}
