const User = require('../../models/User');
const WishlistItem = require('../../models/WishlistItem');
const { profileKeyboard } = require('../keyboards');
const { getBotUsername } = require('../services/telegram');
const { ensureUser } = require('../services/users');

/** Формирует deep link на профиль пользователя: t.me/<bot>?start=view_<id> */
async function buildProfileLink(bot, telegramId) {
  const username = await getBotUsername(bot);
  return `https://t.me/${username}?start=view_${telegramId}`;
}

/** Текст профиля + список подарков */
async function buildProfileText(user) {
  const gifts = await WishlistItem.find({ owner_id: user.telegram_id }).sort({ createdAt: -1 });
  const lines = [
    `👤 ${user.first_name || 'Без имени'}`,
    user.username ? `@${user.username}` : 'юзернейм не указан'
  ];
  if (gifts.length === 0) {
    lines.push('', '🎁 Подарков пока нет.');
  } else {
    lines.push('', `🎁 Подарков: ${gifts.length}`);
    gifts.forEach((g, i) => lines.push(`${i + 1}. ${g.title}${g.price ? ` — ${g.price}` : ''}`));
  }
  return lines.join('\n');
}

/** Показывает профиль пользователя с кнопками */
async function showProfile(ctx, user, { edit = false } = {}) {
  const isSelf = user.telegram_id === ctx.from.id;
  const text = await buildProfileText(user);
  const kb = profileKeyboard({ isSelf, recipientId: user.telegram_id });
  if (edit && ctx.callbackQuery && ctx.callbackQuery.message) {
    try {
      await ctx.editMessageText(text, { reply_markup: kb.reply_markup });
      return;
    } catch (e) { /* шлём новое сообщение */ }
  }
  await ctx.reply(text, kb);
}

/** Показывает профиль по telegram_id (для deep link и поиска) */
async function showProfileById(ctx, telegramId) {
  const user = await User.findOne({ telegram_id: telegramId });
  if (!user) {
    await ctx.reply('😕 Пользователь не найден. Возможно, он ещё не запускал бота.');
    return;
  }
  await showProfile(ctx, user);
}

module.exports = function registerProfile(bot) {
  // Свой профиль
  bot.action('profile:my', async (ctx) => {
    await ctx.answerCbQuery();
    const user = await ensureUser(ctx);
    await showProfile(ctx, user, { edit: true });
  });

  // Поиск пользователя: ввод @username или ID
  bot.action('profile:search', async (ctx) => {
    await ctx.answerCbQuery();
    ctx.session.fsm = { scene: 'profileSearch' };
    await ctx.reply(
      '🔍 Введите @username или Telegram ID пользователя:\n(например @ivan или 123456789)'
    );
  });

  // Обработка ввода поиска
  bot.on('text', async (ctx, next) => {
    const fsm = ctx.session.fsm;
    if (!fsm || fsm.scene !== 'profileSearch') return next();
    delete ctx.session.fsm;

    const raw = (ctx.message.text || '').trim();
    let user = null;
    if (/^\d+$/.test(raw)) {
      user = await User.findOne({ telegram_id: Number(raw) });
    } else {
      const username = raw.replace(/^@/, '').toLowerCase();
      if (username) {
        user = await User.findOne({ username: new RegExp(`^${username}$`, 'i') });
      }
    }
    if (!user) {
      await ctx.reply('😕 Пользователь не найден. Попробуйте ещё раз: 🔍 Найти пользователя');
      return;
    }
    await showProfile(ctx, user);
  });

  // Поделиться профилем (кнопка в чужом/своём профиле)
  bot.action(/^profile:share:(\d+)$/, async (ctx) => {
    await ctx.answerCbQuery();
    const targetId = Number(ctx.match[1]);
    const link = await buildProfileLink(bot, targetId);
    await ctx.reply(
      `🔗 ссылка на профиль:\n${link}\n\nОтправьте её другу — он откроет профиль и список подарков.`
    );
  });
};

module.exports.showProfile = showProfile;
module.exports.showProfileById = showProfileById;
module.exports.buildProfileLink = buildProfileLink;
