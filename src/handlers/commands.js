/**
 * Блок Б: команды /mywishlist, /categories, /reservations, /birthday,
 * /other_projects, /help; reply-кнопки главного меню; меню «Настройки»;
 * inline-режим (answerInlineQuery).
 *
 * Регистрация в bot.js: require('./src/handlers/commands')(bot)
 * (после остальных хендлеров — все FSM-ветки фильтруют по scene и зовут next()).
 */
const { Markup } = require('telegraf');
const User = require('../../models/User');
const WishlistItem = require('../../models/WishlistItem');
const { categoryKeyboard, settingsKeyboard, miniAppUrl } = require('../keyboards');
const { ensureUser } = require('../services/users');
const { showMyGifts, startAdd } = require('./wishlist');
const { showNotificationsList } = require('./notifications');

// Допустимые категории (синхронизировано с models/WishlistItem.js и webapp.js)
const CATEGORIES = new Set(['tech', 'books', 'clothes', 'home', 'hobby', 'other']);

const PROJECTS = [
  {
    title: '📚 HW-Helper — помощник по домашним заданиям',
    url: 'https://github.com/sanek130/Bot-Helper-Project'
  },
  {
    title: '📝 Бот для подготовки к ЕГЭ по русскому языку (паронимы)',
    url: 'https://github.com/Cageyserg/ege-paronym-bot'
  }
];

/** Промо-блок для /start и /help (по спеке) */
const PROMO_BLOCK = [
  '💡 Кстати, я также разрабатываю:',
  '📚 HW-Helper — помощник по домашним заданиям;',
  '📝 Бот для подготовки к ЕГЭ по русскому языку (паронимы);',
  'Узнать больше: /other_projects'
].join('\n');

const OTHER_PROJECTS_TEXT = [
  '🚀 Другие мои проекты:',
  '',
  PROJECTS[0].title,
  PROJECTS[0].url,
  '',
  PROJECTS[1].title,
  PROJECTS[1].url
].join('\n');

function projectsKeyboard() {
  return Markup.inlineKeyboard([
    PROJECTS.map((p) => Markup.button.url(p.title.split(' — ')[0], p.url)),
    [Markup.button.callback('◀️ В главное меню', 'menu:main')]
  ]);
}

/** /mywishlist — свои подарки с индикаторами is_reserved и is_available */
async function showMyWishlist(ctx) {
  const items = await WishlistItem.find({ owner_id: ctx.from.id }).sort({ createdAt: -1 });
  if (!items.length) {
    await ctx.reply(
      '🎁 Ваш вишлист пока пуст. Добавьте первый подарок: /categories или через Mini App.'
    );
    return;
  }
  const now = Date.now();
  const lines = items.map((it, i) => {
    const available = it.is_available !== false;
    const marker = available ? '✅' : '❌';
    let line = `${i + 1}. ${it.title}${it.price ? ` — ${it.price}` : ''} ${marker}`;
    const reservedActive =
      it.is_reserved &&
      it.reserved_by &&
      (!it.reservation_expires_at || new Date(it.reservation_expires_at).getTime() > now);
    if (reservedActive && it.reservation_expires_at) {
      line += `\n   🔒 Забронировано до ${new Date(it.reservation_expires_at).toLocaleDateString('ru-RU')}`;
    } else if (reservedActive) {
      line += '\n   🔒 Забронировано';
    }
    return line;
  });
  await ctx.reply(
    `🎁 Ваши подарки (✅ доступен, ❌ недоступен по ссылке, 🔒 забронирован):\n\n${lines.join('\n')}`
  );
}

/** /reservations — подарки, которые я забронировал для других */
async function showMyReservations(ctx) {
  const items = await WishlistItem.find({ reserved_by: ctx.from.id, is_reserved: true })
    .sort({ reservation_expires_at: 1 });
  if (!items.length) {
    await ctx.reply(
      '📭 Вы пока ничего не бронировали. Найдите друга и забронируйте подарок для его вишлиста!'
    );
    return;
  }
  const now = Date.now();
  const lines = [];
  for (const it of items) {
    const owner = await User.findOne({ telegram_id: it.owner_id });
    const ownerName = owner
      ? owner.username
        ? `@${owner.username}`
        : owner.first_name || `id${it.owner_id}`
      : `id${it.owner_id}`;
    let suffix = '';
    if (it.reservation_expires_at) {
      const exp = new Date(it.reservation_expires_at);
      suffix = exp.getTime() < now ? ` — ⌛ срок истёк` : ` — до ${exp.toLocaleDateString('ru-RU')}`;
    }
    lines.push(`• ${it.title}${it.price ? ` (${it.price})` : ''} → для ${ownerName}${suffix}`);
  }
  await ctx.reply(`📦 Подарки, которые вы забронировали:\n\n${lines.join('\n')}`);
}

/** Разбор даты ДР: ДД.ММ.ГГГГ или ГГГГ-ММ-ДД. Возвращает Date (UTC) или null. */
function parseBirthday(raw) {
  const s = String(raw || '').trim();
  let y, mo, d;
  let m = s.match(/^(\d{1,2})\.(\d{1,2})\.(\d{4})$/);
  if (m) {
    d = Number(m[1]); mo = Number(m[2]); y = Number(m[3]);
  } else {
    m = s.match(/^(\d{4})-(\d{1,2})-(\d{1,2})$/);
    if (!m) return null;
    y = Number(m[1]); mo = Number(m[2]); d = Number(m[3]);
  }
  if (mo < 1 || mo > 12 || d < 1 || d > 31) return null;
  const date = new Date(Date.UTC(y, mo - 1, d));
  // Проверка реальной календарной даты (29.02 и т.п.)
  if (date.getUTCFullYear() !== y || date.getUTCMonth() !== mo - 1 || date.getUTCDate() !== d) {
    return null;
  }
  return date;
}

/** Запуск сценария установки/изменения ДР */
async function startBirthdayFlow(ctx) {
  const user = await ensureUser(ctx);
  ctx.session.fsm = { scene: 'birthday' };
  const cur = user.birthday ? new Date(user.birthday).toLocaleDateString('ru-RU') : 'не задан';
  await ctx.reply(
    `🎂 Ваш день рождения: ${cur}.\n` +
    'Отправьте дату в формате ДД.ММ.ГГГГ или ГГГГ-ММ-ДД (или «отмена»).'
  );
}

/** Экранирование для parse_mode не требуется — текст без разметки */
function inlineCardText(it) {
  const lines = [`🎁 ${it.title}`];
  if (it.price) lines.push(`💰 ${it.price}`);
  if (it.description) lines.push(`📝 ${it.description}`);
  if (it.link) lines.push(`🔗 ${it.link}`);
  return lines.join('\n');
}

module.exports = function registerCommands(bot) {
  // --- Команды ---

  bot.command('mywishlist', async (ctx) => {
    await ensureUser(ctx);
    await showMyWishlist(ctx);
  });

  bot.command('categories', async (ctx) => {
    await ensureUser(ctx);
    await ctx.reply('📂 Выберите категорию нового подарка:', categoryKeyboard());
  });

  // Выбор категории → пресет category в FSM добавления подарка
  bot.action(/^cat:add:(\w+)$/, async (ctx) => {
    const category = ctx.match[1];
    if (!CATEGORIES.has(category)) {
      await ctx.answerCbQuery('Неизвестная категория');
      return;
    }
    await ctx.answerCbQuery();
    await startAdd(ctx, { category });
  });

  bot.command('reservations', async (ctx) => {
    await ensureUser(ctx);
    await showMyReservations(ctx);
  });

  bot.command('birthday', async (ctx) => {
    await startBirthdayFlow(ctx);
  });

  // Ввод даты в сцене birthday (фильтр по scene, остальное — next())
  bot.on('text', async (ctx, next) => {
    const fsm = ctx.session.fsm;
    if (!fsm || fsm.scene !== 'birthday') return next();
    const raw = (ctx.message.text || '').trim();
    if (/^отмена$/i.test(raw) || raw === '/cancel') {
      delete ctx.session.fsm;
      await ctx.reply('✅ Отменено. День рождения не изменён.');
      return;
    }
    const date = parseBirthday(raw);
    if (!date) {
      await ctx.reply('⛔ Не удалось распознать дату. Отправьте её в формате ДД.ММ.ГГГГ или ГГГГ-ММ-ДД либо «отмена».');
      return;
    }
    const user = await ensureUser(ctx);
    user.birthday = date;
    await user.save();
    delete ctx.session.fsm;
    await ctx.reply(
      `✅ День рождения сохранён: ${date.toLocaleDateString('ru-RU')}. ` +
      'Напоминание друзьям уйдёт за 7 дней до даты.'
    );
  });

  bot.command('other_projects', async (ctx) => {
    await ensureUser(ctx);
    await ctx.reply(OTHER_PROJECTS_TEXT, projectsKeyboard());
  });

  bot.help(async (ctx) => {
    await ensureUser(ctx);
    const text = [
      'ℹ️ Помощь. Доступные команды:',
      '',
      '/mywishlist — ваши подарки (метки брони и доступности)',
      '/categories — добавить подарок с выбором категории',
      '/reservations — подарки, которые вы забронировали для других',
      '/birthday — установить/изменить день рождения',
      '/other_projects — другие мои проекты',
      '/menu — главное меню',
      '',
      PROMO_BLOCK
    ].join('\n');
    await ctx.reply(text);
  });

  // --- Reply-кнопки главного меню ---

  bot.hears('🎁 Мой вишлист', async (ctx) => {
    await ensureUser(ctx);
    await showMyGifts(ctx);
  });

  bot.hears('🔍 Найти друга', async (ctx) => {
    await ensureUser(ctx);
    ctx.session.fsm = { scene: 'profileSearch' };
    await ctx.reply(
      '🔍 Введите @username или Telegram ID пользователя:\n(например @ivan или 123456789)'
    );
  });

  bot.hears('📬 Уведомления', async (ctx) => {
    await ensureUser(ctx);
    await showNotificationsList(ctx);
  });

  bot.hears('⚙️ Настройки', async (ctx) => {
    await ensureUser(ctx);
    await ctx.reply('⚙️ Настройки:', settingsKeyboard());
  });

  // --- Меню «Настройки» ---

  bot.action('settings:birthday', async (ctx) => {
    await ctx.answerCbQuery();
    await startBirthdayFlow(ctx);
  });

  bot.action('settings:projects', async (ctx) => {
    await ctx.answerCbQuery();
    await ctx.reply(OTHER_PROJECTS_TEXT, projectsKeyboard());
  });

  // --- Inline-режим: выбор подарка из своего вишлиста ---
  // Включение inline через BotFather — ручной шаг пользователя.
  bot.on('inline_query', async (ctx) => {
    const query = (ctx.query || '').trim().toLowerCase();
    let items = await WishlistItem.find({ owner_id: ctx.from.id })
      .sort({ createdAt: -1 })
      .limit(30);
    if (query) {
      items = items.filter((it) => (it.title || '').toLowerCase().includes(query));
    }

    if (!items.length) {
      // Пустой ответ, если есть запрос-фильтр; иначе — подсказка-статья
      const results = query
        ? []
        : [
            {
              type: 'article',
              id: 'empty_hint',
              title: '🎁 У вас пока нет подарков',
              description: 'Добавьте подарки в вишлист — они появятся здесь',
              input_message_content: {
                message_text:
                  '🎁 В вашем вишлисте пока нет подарков.\n' +
                  'Добавьте их через /categories или Mini App — и вернитесь к inline-поиску.'
              }
            }
          ];
      await ctx.answerInlineQuery(results, { cache_time: 30, is_personal: true });
      return;
    }

    const url = miniAppUrl();
    const results = items.map((it) => {
      const result = {
        type: 'article',
        id: String(it._id),
        title: it.title,
        description: it.price ? `💰 ${it.price}` : 'Нажмите, чтобы отправить в чат',
        input_message_content: {
          message_text: inlineCardText(it),
          reply_markup: {
            inline_keyboard: [
              [{ text: '🎁 Посмотреть вишлист', web_app: { url } }]
            ]
          }
        }
      };
      // Превью: первое фото с https-ссылкой (OG-парсинг), если есть
      const firstPhoto = Array.isArray(it.photos) && it.photos[0] ? it.photos[0] : null;
      if (firstPhoto && typeof firstPhoto.url === 'string' && firstPhoto.url.startsWith('https://')) {
        result.thumbnail_url = firstPhoto.url;
        result.thumbnail_width = 160;
        result.thumbnail_height = 160;
      }
      return result;
    });

    await ctx.answerInlineQuery(results.slice(0, 50), { cache_time: 60, is_personal: true });
  });
};

module.exports.PROMO_BLOCK = PROMO_BLOCK;
module.exports.showMyWishlist = showMyWishlist;
module.exports.showMyReservations = showMyReservations;
module.exports.parseBirthday = parseBirthday;