let cachedUsername = null;

/**
 * Возвращает username бота (кэшируется после первого вызова).
 * Нужен для построения deep link t.me/<bot_username>?start=view_<id>.
 */
async function getBotUsername(bot) {
  if (!cachedUsername) {
    const me = await bot.telegram.getMe();
    cachedUsername = me.username;
  }
  return cachedUsername;
}

module.exports = { getBotUsername };
