const { Markup } = require('telegraf');
const WishlistItem = require('../../models/WishlistItem');
const { skipKeyboard, giftsKeyboard, giftCardKeyboard } = require('../keyboards');

/**
 * Пошаговый FSM создания вишлиста:
 * Название -> Ссылка -> Цена -> Фото -> Описание.
 * На каждом шаге доступна кнопка «Пропустить» (кроме обязательного названия).
 * Состояние хранится в ctx.session.fsm = { scene: 'wishlist', step, data }.
 */
const STEPS = [
  { key: 'title', prompt: 'Введите название подарка:', required: true },
  { key: 'link', prompt: 'Отправьте ссылку на товар:', required: false },
  { key: 'price', prompt: 'Укажите цену:', required: false },
  { key: 'photo', prompt: 'Отправьте фото подарка:', required: false, photo: true },
  { key: 'description', prompt: 'Добавьте описание (по желанию):', required: false }
];

/** Запрашивает текущий шаг FSM */
async function askStep(ctx) {
  const fsm = ctx.session.fsm;
  const step = STEPS[fsm.step];
  await ctx.reply(
    `🎁 Новый подарок — шаг ${fsm.step + 1}/${STEPS.length}.\n${step.prompt}`,
    skipKeyboard()
  );
}

/** Принимает значение текущего шага и переходит дальше */
async function acceptValue(ctx, value) {
  const fsm = ctx.session.fsm;
  const step = STEPS[fsm.step];
  const trimmed = value === undefined || value === null ? '' : String(value).trim();

  if (step.required && !trimmed) {
    await ctx.reply(`⛔ Это поле обязательно.\n${step.prompt}`, skipKeyboard());
    return;
  }
  if (trimmed) {
    // для шага фото храним file_id под ключом photo_file_id
    fsm.data[step.key === 'photo' ? 'photo_file_id' : step.key] = trimmed;
  }
  fsm.step += 1;
  if (fsm.step >= STEPS.length) {
    await saveGiftCard(ctx);
    return;
  }
  await askStep(ctx);
}

/** Сохраняет подарок в БД и показывает карточку */
async function saveGiftCard(ctx) {
  const fsm = ctx.session.fsm;
  delete ctx.session.fsm;

  const item = await WishlistItem.create({ owner_id: ctx.from.id, ...fsm.data });

  const lines = ['🎁 Подарок сохранён!', `📦 ${item.title}`];
  if (item.link) lines.push(`🔗 ${item.link}`);
  if (item.price) lines.push(`💰 ${item.price}`);
  if (item.description) lines.push(`📝 ${item.description}`);
  const text = lines.join('\n');

  if (item.photo_file_id) {
    await ctx.replyWithPhoto(item.photo_file_id, {
      caption: text,
      ...giftCardKeyboard()
    });
  } else {
    await ctx.reply(text, giftCardKeyboard());
  }
}

/** Запуск FSM создания подарка. data — начальные поля (напр. { category }). */
async function startAdd(ctx, data = {}) {
  ctx.session.fsm = { scene: 'wishlist', step: 0, data: { ...data } };
  await askStep(ctx);
}

/** Показывает список подарков пользователя */
async function showMyGifts(ctx, edit = false) {
  const items = await WishlistItem.find({ owner_id: ctx.from.id }).sort({ createdAt: -1 });
  let text;
  if (items.length === 0) {
    text = '🎁 У вас пока нет подарков. Добавьте первый!';
  } else {
    text = '🎁 Ваши подарки:\n\n' + items
      .map((it, i) => `${i + 1}. ${it.title}${it.price ? ` — ${it.price}` : ''}`)
      .join('\n');
  }
  const kb = giftsKeyboard();
  if (edit && ctx.callbackQuery && ctx.callbackQuery.message) {
    try {
      await ctx.editMessageText(text, { reply_markup: kb.reply_markup });
      return;
    } catch (e) { /* шлём новое сообщение */ }
  }
  await ctx.reply(text, kb);
}

module.exports = function registerWishlist(bot) {
  // Список своих подарков
  bot.action('wl:my', async (ctx) => {
    await ctx.answerCbQuery();
    await showMyGifts(ctx, true);
  });

  // Запуск пошагового добавления
  bot.action('wl:add', async (ctx) => {
    await ctx.answerCbQuery();
    await startAdd(ctx);
  });

  // Кнопка «Пропустить» на шагах FSM
  bot.action('wl:skip', async (ctx) => {
    await ctx.answerCbQuery();
    const fsm = ctx.session.fsm;
    if (!fsm || fsm.scene !== 'wishlist') return;
    await acceptValue(ctx, undefined);
  });

  // Фото на шаге «Фото»
  bot.on('photo', async (ctx, next) => {
    const fsm = ctx.session.fsm;
    if (!fsm || fsm.scene !== 'wishlist') return next();
    const step = STEPS[fsm.step];
    if (!step || !step.photo) {
      return ctx.reply('📷 На этом шаге фото не нужно. Отправьте текстом или нажмите «Пропустить».');
    }
    const photos = ctx.message.photo;
    const file_id = photos[photos.length - 1].file_id; // самый большой размер
    await acceptValue(ctx, file_id);
  });

  // Текст на остальных шагах FSM
  bot.on('text', async (ctx, next) => {
    const fsm = ctx.session.fsm;
    if (!fsm || fsm.scene !== 'wishlist') return next();
    const step = STEPS[fsm.step];
    if (!step) return next();
    if (step.photo) {
      return ctx.reply('📷 На этом шаге отправьте фото или нажмите «Пропустить».');
    }
    await acceptValue(ctx, ctx.message.text);
  });
};

module.exports.startAdd = startAdd;
module.exports.showMyGifts = showMyGifts;
