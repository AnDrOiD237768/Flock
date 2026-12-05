import '../bootstrap.js';
import { guardAuthenticatedPage } from '../lib/guards.js';

// Без активной сессии guard перенаправит на loginPage.html?next=accountPage.html.
const session = await guardAuthenticatedPage();

if (session) {
    // Профиль. Логика появится на этапе 4.
}
