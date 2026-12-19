const { Markup } = require('telegraf');
const AnonymousMessage = require('../../models/AnonymousMessage');
const { ensureUser } = require('../services/users');
const { mainMenuKeyboard } = require('../keyboards');
const { showProfileById } = require('./profile');

/** Показывает главное меню (новым сообщением или правкой текущего) */
async function showMainMenu(ctx, edit = false) {
  await ensureUser(ctx);
  const unread = await AnonymousMessage.countDocuments({
    recipient_id: ctx.from.id,
    is_read: false
  });
  const text = '🏠 Главное меню. Выберите действие:';
  const kb = mainMenuKeyboard(unread);
  if (edit && ctx.callbackQuery && ctx.callbackQuery.message) {
    try {
      // При правке передаём только inline-кнопки: reply-клавиатура
      // (web_app «Mini App») в editMessageText не поддерживается.
      await ctx.editMessageText(text, {
        reply_markup: { inline_keyboard: kb.reply_markup.inline_keyboard }
      });
      return;
    } catch (e) {
      // сообщение не изменилось / слишком старое — шлём новое
    }
  }
  await ctx.reply(text, kb);
}

/**
 * Регистрация хендлеров главного меню: /start (+ deep link), /menu,
 * возврат в меню по кнопке.
 */
module.exports = function registerMenu(bot) {
  // /start с поддержкой deep link: t.me/<bot>?start=view_<telegram_id>
  bot.start(async (ctx) => {
    await ensureUser(ctx);
    const payload = ctx.startPayload || '';
    if (payload.startsWith('view_')) {
      const id = Number(payload.slice(5));
      if (Number.isInteger(id) && id > 0) {
        await showProfileById(ctx, id);
        return;
      }
    }
    await showMainMenu(ctx);
    // Промо-блок по спеке (после главного меню)
    const { PROMO_BLOCK } = require('./commands');
    await ctx.reply(PROMO_BLOCK);
  });

  bot.command('menu', async (ctx) => {
    await showMainMenu(ctx);
  });

  bot.action('menu:main', async (ctx) => {
    await ctx.answerCbQuery();
    await showMainMenu(ctx, true);
  });
};

module.exports.showMainMenu = showMainMenu;
