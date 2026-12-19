/**
 * Telegram Mini App: REST API + раздача статики из public/.
 *
 * Подключение в bot.js: mountWebapp(app, { bot })
 *
 * Авторизация — Telegram Web App initData (HMAC-SHA256, см. src/services/initdata.js).
 * Фронтенд передаёт initData в заголовке "Authorization: tma <initData>"
 * (дублирующий вариант: заголовок "X-Init-Data").
 *
 * Все записи вишлиста доступны только владельцу; публичны только
 * GET /api/user/:telegramId и GET /api/user/username/:username.
 */
const express = require('express');
const path = require('path');

const User = require('../models/User');
const WishlistItem = require('../models/WishlistItem');
const { validateInitData } = require('./services/initdata');
const { getBotUsername } = require('./services/telegram');

const PUBLIC_DIR = path.join(__dirname, '..', 'public');

// Ограничения полей (совпадают с maxlength во фронтенде)
const MAX_TITLE = 200;
const MAX_PRICE = 50;
const MAX_DESCRIPTION = 500;
const MAX_PHOTO_FILE_ID = 200;

/** Экранирует спецсимволы регулярного выражения (для поиска по username) */
function escapeRegex(s) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** Достаёт initData из заголовков запроса */
function extractInitData(req) {
  const auth = req.get('Authorization') || '';
  if (auth.startsWith('tma ')) return auth.slice(4).trim();
  const direct = req.get('X-Init-Data');
  return direct ? direct.trim() : null;
}

/** Middleware: проверяет initData, кладёт пользователя Telegram в req.tgUser */
function requireInitData(req, res, next) {
  const initData = extractInitData(req);
  if (!initData) {
    return res.status(401).json({ error: 'требуется initData (заголовок Authorization: tma <initData>)' });
  }
  const result = validateInitData(initData, process.env.BOT_TOKEN);
  if (!result.ok) {
    return res.status(401).json({ error: result.error });
  }
  req.tgUser = result.user;
  return next();
}

/** Находит или создаёт User по пользователю из initData (аналог ensureUser из бота) */
async function ensureUserFromTg(tgUser) {
  const telegram_id = tgUser.id;
  const username = tgUser.username || undefined;
  const first_name = tgUser.first_name || undefined;
  const profile_link = username
    ? `https://t.me/${username}`
    : `tg://user?id=${telegram_id}`;

  let user = await User.findOne({ telegram_id });
  if (!user) {
    user = await User.create({ telegram_id, username, first_name, profile_link });
  } else {
    let changed = false;
    if (username !== undefined && user.username !== username) { user.username = username; changed = true; }
    if (first_name !== undefined && user.first_name !== first_name) { user.first_name = first_name; changed = true; }
    if (user.profile_link !== profile_link) { user.profile_link = profile_link; changed = true; }
    if (changed) await user.save();
  }
  return user;
}

/** Публичное представление элемента вишлиста */
function serializeItem(item) {
  return {
    id: item._id.toString(),
    owner_id: item.owner_id,
    title: item.title,
    link: item.link || '',
    price: item.price || '',
    description: item.description || '',
    photo_file_id: item.photo_file_id || '',
    createdAt: item.createdAt
  };
}

/** Публичное представление пользователя */
function serializeUser(user) {
  return {
    telegram_id: user.telegram_id,
    username: user.username || '',
    first_name: user.first_name || '',
    profile_link: user.profile_link || ''
  };
}

/**
 * Валидация тела запроса (создание/редактирование подарка).
 * @param {object} body — req.body
 * @param {boolean} partial — true для PATCH (поля необязательны, title уже существует)
 * @returns {{ errors: string[], out: object }}
 */
function validateItemPayload(body, { partial = false } = {}) {
  const errors = [];
  const out = {};
  const src = body && typeof body === 'object' ? body : {};
  const has = (k) => src[k] !== undefined && src[k] !== null;

  if (!partial || has('title')) {
    const title = String(src.title ?? '').trim();
    if (!title) {
      errors.push('title — обязательное поле');
    } else if (title.length > MAX_TITLE) {
      errors.push(`title — не длиннее ${MAX_TITLE} символов`);
    } else {
      out.title = title;
    }
  }

  if (has('link')) {
    const link = String(src.link).trim();
    if (link) {
      try {
        const u = new URL(link);
        if (u.protocol !== 'http:' && u.protocol !== 'https:') throw new Error('protocol');
        out.link = link;
      } catch (e) {
        errors.push('link — должен быть корректным http(s) URL');
      }
    } else {
      out.link = '';
    }
  }

  if (has('price')) {
    const price = String(src.price).trim();
    if (price.length > MAX_PRICE) errors.push(`price — не длиннее ${MAX_PRICE} символов`);
    else out.price = price;
  }

  if (has('description')) {
    const description = String(src.description).trim();
    if (description.length > MAX_DESCRIPTION) errors.push(`description — не длиннее ${MAX_DESCRIPTION} символов`);
    else out.description = description;
  }

  if (has('photo_file_id')) {
    const photo = String(src.photo_file_id).trim();
    if (photo.length > MAX_PHOTO_FILE_ID) errors.push('photo_file_id — слишком длинный');
    else out.photo_file_id = photo;
  }

  return { errors, out };
}

/** Публичный профиль пользователя + его вишлист (без авторизации) */
async function publicProfile(user) {
  const items = await WishlistItem.find({ owner_id: user.telegram_id }).sort({ createdAt: -1 });
  return {
    user: serializeUser(user),
    wishlist: items.map(serializeItem)
  };
}

/**
 * Монтирует Mini App в Express-приложение:
 * статика из public/, JSON-парсинг, REST API /api/*, 404 и обработчик ошибок.
 * @param {import('express').Express} app
 * @param {{ bot?: import('telegraf').Telegraf }} deps — экземпляр бота (для getBotUsername)
 */
function mountWebapp(app, { bot } = {}) {
  // Статика из public/ (index.html отдаётся на /)
  app.use(express.static(PUBLIC_DIR));
  app.use(express.json({ limit: '64kb' }));

  const api = express.Router();

  // --- Аутентифицированные эндпоинты (initData обязательна) ---

  // Текущий пользователь (+ username бота для deep link «Поделиться»)
  api.get('/me', requireInitData, async (req, res) => {
    try {
      const user = await ensureUserFromTg(req.tgUser);
      let botUsername = '';
      if (bot) {
        try { botUsername = await getBotUsername(bot); } catch (e) { /* getMe недоступен — не критично */ }
      }
      res.json({ user: serializeUser(user), botUsername });
    } catch (err) {
      console.error('/api/me — ошибка:', err.message);
      res.status(500).json({ error: 'ошибка сервера' });
    }
  });

  // Мои подарки
  api.get('/wishlist', requireInitData, async (req, res) => {
    try {
      const items = await WishlistItem.find({ owner_id: req.tgUser.id }).sort({ createdAt: -1 });
      res.json({ items: items.map(serializeItem) });
    } catch (err) {
      console.error('/api/wishlist GET — ошибка:', err.message);
      res.status(500).json({ error: 'ошибка сервера' });
    }
  });

  // Создать подарок
  api.post('/wishlist', requireInitData, async (req, res) => {
    try {
      const { errors, out } = validateItemPayload(req.body);
      if (errors.length) return res.status(400).json({ error: errors.join('; ') });
      const item = await WishlistItem.create({ ...out, owner_id: req.tgUser.id });
      res.status(201).json({ item: serializeItem(item) });
    } catch (err) {
      console.error('/api/wishlist POST — ошибка:', err.message);
      res.status(500).json({ error: 'ошибка сервера' });
    }
  });

  // Редактировать свой подарок
  api.patch('/wishlist/:id', requireInitData, async (req, res) => {
    try {
      const item = await WishlistItem.findById(req.params.id);
      if (!item) return res.status(404).json({ error: 'подарок не найден' });
      if (item.owner_id !== req.tgUser.id) {
        return res.status(403).json({ error: 'это не ваш подарок' });
      }
      const { errors, out } = validateItemPayload(req.body, { partial: true });
      if (errors.length) return res.status(400).json({ error: errors.join('; ') });
      Object.assign(item, out);
      await item.save();
      res.json({ item: serializeItem(item) });
    } catch (err) {
      if (err.name === 'CastError') return res.status(404).json({ error: 'подарок не найден' });
      console.error('/api/wishlist PATCH — ошибка:', err.message);
      res.status(500).json({ error: 'ошибка сервера' });
    }
  });

  // Удалить свой подарок
  api.delete('/wishlist/:id', requireInitData, async (req, res) => {
    try {
      const item = await WishlistItem.findById(req.params.id);
      if (!item) return res.status(404).json({ error: 'подарок не найден' });
      if (item.owner_id !== req.tgUser.id) {
        return res.status(403).json({ error: 'это не ваш подарок' });
      }
      await item.deleteOne();
      res.json({ ok: true });
    } catch (err) {
      if (err.name === 'CastError') return res.status(404).json({ error: 'подарок не найден' });
      console.error('/api/wishlist DELETE — ошибка:', err.message);
      res.status(500).json({ error: 'ошибка сервера' });
    }
  });

  // --- Публичные эндпоинты (без авторизации) ---

  // Профиль по username (@username или username)
  api.get('/user/username/:username', async (req, res) => {
    try {
      const username = String(req.params.username || '').replace(/^@/, '').trim().toLowerCase();
      if (!username) return res.status(400).json({ error: 'укажите username' });
      const user = await User.findOne({ username: new RegExp(`^${escapeRegex(username)}$`, 'i') });
      if (!user) return res.status(404).json({ error: 'пользователь не найден' });
      res.json(await publicProfile(user));
    } catch (err) {
      console.error('/api/user/username — ошибка:', err.message);
      res.status(500).json({ error: 'ошибка сервера' });
    }
  });

  // Профиль по Telegram ID
  api.get('/user/:telegramId', async (req, res) => {
    try {
      const id = Number(req.params.telegramId);
      if (!Number.isInteger(id) || id <= 0) {
        return res.status(400).json({ error: 'telegramId должен быть положительным целым числом' });
      }
      const user = await User.findOne({ telegram_id: id });
      if (!user) return res.status(404).json({ error: 'пользователь не найден' });
      res.json(await publicProfile(user));
    } catch (err) {
      console.error('/api/user — ошибка:', err.message);
      res.status(500).json({ error: 'ошибка сервера' });
    }
  });

  app.use('/api', api);

  // Неизвестный /api/* путь — JSON 404
  app.use('/api', (req, res) => {
    res.status(404).json({ error: 'эндпоинт не найден' });
  });

  // Общий обработчик ошибок (невалидный JSON в теле и прочее)
  // eslint-disable-next-line no-unused-vars
  app.use((err, req, res, next) => {
    if (err.type === 'entity.parse.failed' || err instanceof SyntaxError) {
      return res.status(400).json({ error: 'некорректный JSON в теле запроса' });
    }
    console.error('webapp — необработанная ошибка:', err.message);
    res.status(500).json({ error: 'ошибка сервера' });
  });
}

module.exports = { mountWebapp, requireInitData, extractInitData };