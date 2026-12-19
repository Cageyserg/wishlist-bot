/**
 * Уведомления владельцу вишлиста о событиях с его подарками.
 *
 * Все функции безопасны: если бот не передан, Telegram недоступен или
 * получатель заблокировал бота — ошибка только логируется, не бросается
 * (уведомление не должно ломать основной поток: endpoint или cron-job).
 *
 * Вызываются из:
 *  - src/webapp.js: POST/DELETE /api/wishlist/:id/reserve;
 *  - src/cron/index.js: еженедельная проверка доступности ссылок.
 */

/** Отправляет сообщение владельцу; никогда не бросает. Возвращает true при успехе. */
async function safeSend(bot, chatId, text) {
  if (!bot || !bot.telegram || !chatId) return false;
  try {
    await bot.telegram.sendMessage(chatId, text);
    return true;
  } catch (e) {
    console.error(`[notifications] не удалось отправить сообщение ${chatId}:`, e.message);
    return false;
  }
}

/** Подарок забронировали → уведомляем владельца. */
async function notifyReserved(bot, item) {
  if (!item) return false;
  return safeSend(bot, item.owner_id, `🎁 Ваш подарок '${item.title}' забронирован!`);
}

/** Бронь сняли → уведомляем владельца. */
async function notifyUnreserved(bot, item) {
  if (!item) return false;
  return safeSend(bot, item.owner_id, `⚠️ Бронь с подарка '${item.title}' снята`);
}

/** Товар стал недоступен по ссылке (cron) → уведомляем владельца. */
async function notifyUnavailable(bot, item) {
  if (!item) return false;
  return safeSend(bot, item.owner_id, `❌ Товар '${item.title}' больше недоступен по ссылке`);
}

module.exports = { safeSend, notifyReserved, notifyUnreserved, notifyUnavailable };