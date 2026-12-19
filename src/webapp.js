/**
 * Telegram Mini App: REST API + раздача статики из public/.
 *
 * Подключение в bot.js: mountWebapp(app, { bot })
 *
 * Авторизация — Telegram Web App initData (HMAC-SHA256, см. src/services/initdata.js).
 * Фронтенд передаёт initData в заголовке "Authorization: tma <initData>"
 * (дублирующий вариант: заголовок "X-Init-Data").
 *
 * Публичны GET /api/user/:telegramId, GET /api/user/username/:username
 * и GET /api/wishlist/:id (чужие вишлисты видны всем — по ним бронируют).
 */
const express = require('express');
const path = require('path');
// OGS v6: CJS-экспорт — сама функция (module.exports = run)
const ogs = require('open-graph-scraper');

const User = require('../models/User');
const WishlistItem = require('../models/WishlistItem');
const { validateInitData } = require('./services/initdata');
const { getBotUsername } = require('./services/telegram');
const { notifyReserved, notifyUnreserved } = require('./services/notifications');

const PUBLIC_DIR = path.join(__dirname, '..', 'public');

// Ограничения полей (совпадают с maxlength во фронтенде)
const MAX_TITLE = 200;
const MAX_PRICE = 50;
const MAX_DESCRIPTION = 500;
const MAX_PHOTO_FILE_ID = 200;
const MAX_PHOTOS = 10;

// Допустимые значения category/priority (синхронизировано с models/WishlistItem.js)
const CATEGORIES = ['tech', 'books', 'clothes', 'home', 'hobby', 'other'];
const PRIORITIES = ['must_have', 'would_like', 'just_idea'];

// Срок действия брони: 30 дней
const RESERVATION_DAYS = 30;
const DAY_MS = 24 * 60 * 60 * 1000;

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
function serializeItem(item, reservedByName = '') {
  return {
    id: item._id.toString(),
    owner_id: item.owner_id,
    title: item.title,
    link: item.link || '',
    price: item.price || '',
    description: item.description || '',
    photo_file_id: item.photo_file_id || '',
    photos: item.photos || [],
    is_reserved: Boolean(item.is_reserved),
    reserved_by: item.reserved_by ?? null,
    reserved_by_name: reservedByName,
    reservation_expires_at: item.reservation_expires_at || null,
    is_available: item.is_available !== false,
    category: item.category || 'other',
    priority: item.priority || 'would_like',
    createdAt: item.createdAt
  };
}

/** Имя забронировавшего («@username» или first_name), '' если нет брони */
async function resolveReservedByName(item) {
  if (!item.is_reserved || !item.reserved_by) return '';
  try {
    const u = await User.findOne({ telegram_id: item.reserved_by });
    if (!u) return '';
    return u.username ? `@${u.username}` : (u.first_name || '');
  } catch (e) {
    return '';
  }
}

/** Активна ли бронь (не истекла ли) */
function isReservationActive(item) {
  return Boolean(
    item.is_reserved &&
    item.reserved_by &&
    (!item.reservation_expires_at || item.reservation_expires_at.getTime() > Date.now())
  );
}

/** Публичное представление пользователя */
function serializeUser(user) {
  return {
    telegram_id: user.telegram_id,
    username: user.username || '',
    first_name: user.first_name || '',
    profile_link: user.profile_link || '',
    birthday: user.birthday || null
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

  if (has('photos')) {
    const arr = Array.isArray(src.photos) ? src.photos : [src.photos];
    if (arr.length > MAX_PHOTOS) {
      errors.push(`photos — не более ${MAX_PHOTOS} фото`);
    } else if (arr.some((p) => typeof p !== 'string' || !p.trim() || p.trim().length > MAX_PHOTO_FILE_ID)) {
      errors.push('photos — массив непустых file_id (каждый не длиннее ' + MAX_PHOTO_FILE_ID + ')');
    } else {
      out.photos = arr.map((p) => p.trim());
    }
  }

  if (has('category')) {
    const category = String(src.category).trim();
    if (!CATEGORIES.includes(category)) {
      errors.push(`category — одно из: ${CATEGORIES.join(', ')}`);
    } else {
      out.category = category;
    }
  }

  if (has('priority')) {
    const priority = String(src.priority).trim();
    if (!PRIORITIES.includes(priority)) {
      errors.push(`priority — одно из: ${PRIORITIES.join(', ')}`);
    } else {
      out.priority = priority;
    }
  }

  return { errors, out };
}

/** Публичный профиль пользователя + его вишлист + статистика (без авторизации) */
async function publicProfile(user) {
  const items = await WishlistItem.find({ owner_id: user.telegram_id }).sort({ createdAt: -1 });
  const stats = {
    total: items.length,
    reserved: items.filter((i) => isReservationActive(i)).length,
    unavailable: items.filter((i) => i.is_available === false).length
  };
  return {
    user: serializeUser(user),
    wishlist: items.map((i) => serializeItem(i)),
    stats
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

  // Установить/очистить день рождения (body: { birthday: 'YYYY-MM-DD' | ISO | null })
  api.patch('/me/birthday', requireInitData, async (req, res) => {
    try {
      const user = await ensureUserFromTg(req.tgUser);
      const raw = req.body && typeof req.body === 'object' ? req.body.birthday : undefined;

      if (raw === null || raw === '') {
        // Очистка даты
        user.birthday = undefined;
        await user.save();
        return res.json({ user: serializeUser(user) });
      }
      if (raw === undefined) {
        return res.status(400).json({ error: 'укажите поле birthday (строка даты или null для очистки)' });
      }

      const date = new Date(String(raw).trim());
      if (Number.isNaN(date.getTime())) {
        return res.status(400).json({ error: 'birthday — некорректная дата (ожидается YYYY-MM-DD или ISO)' });
      }
      user.birthday = date;
      await user.save();
      res.json({ user: serializeUser(user) });
    } catch (err) {
      console.error('/api/me/birthday — ошибка:', err.message);
      res.status(500).json({ error: 'ошибка сервера' });
    }
  });

  // Забронировать чужой подарок (бронь на 30 дней)
  api.post('/wishlist/:id/reserve', requireInitData, async (req, res) => {
    try {
      const item = await WishlistItem.findById(req.params.id);
      if (!item) return res.status(404).json({ error: 'подарок не найден' });
      if (item.owner_id === req.tgUser.id) {
        return res.status(403).json({ error: 'нельзя забронировать свой подарок' });
      }
      if (item.is_available === false) {
        return res.status(409).json({ error: 'подарок помечен как недоступный' });
      }
      // Уже забронирован другим (и бронь не истекла)?
      if (isReservationActive(item) && item.reserved_by !== req.tgUser.id) {
        return res.status(409).json({ error: 'подарок уже забронирован' });
      }
      // Своя истёкшая/активная бронь — продлеваем/перезаключаем
      item.is_reserved = true;
      item.reserved_by = req.tgUser.id;
      item.reserved_at = new Date();
      item.reservation_expires_at = new Date(Date.now() + RESERVATION_DAYS * DAY_MS);
      await item.save();
      const reservedByName = await resolveReservedByName(item);
      // Уведомление владельцу (безопасно: ошибки логируются внутри сервиса)
      await notifyReserved(bot, item);
      res.json({ item: serializeItem(item, reservedByName) });
    } catch (err) {
      if (err.name === 'CastError') return res.status(404).json({ error: 'подарок не найден' });
      console.error('/api/wishlist/:id/reserve POST — ошибка:', err.message);
      res.status(500).json({ error: 'ошибка сервера' });
    }
  });

  // Снять свою бронь (только reserved_by)
  api.delete('/wishlist/:id/reserve', requireInitData, async (req, res) => {
    try {
      const item = await WishlistItem.findById(req.params.id);
      if (!item) return res.status(404).json({ error: 'подарок не найден' });
      if (!item.is_reserved || !item.reserved_by) {
        return res.status(404).json({ error: 'бронь не найдена' });
      }
      if (item.reserved_by !== req.tgUser.id) {
        return res.status(403).json({ error: 'бронь оформил другой пользователь' });
      }
      item.is_reserved = false;
      item.reserved_by = null;
      item.reserved_at = undefined;
      item.reservation_expires_at = undefined;
      await item.save();
      // Уведомление владельцу о снятии брони (ошибки логируются внутри сервиса)
      await notifyUnreserved(bot, item);
      res.json({ item: serializeItem(item) });
    } catch (err) {
      if (err.name === 'CastError') return res.status(404).json({ error: 'подарок не найден' });
      console.error('/api/wishlist/:id/reserve DELETE — ошибка:', err.message);
      res.status(500).json({ error: 'ошибка сервера' });
    }
  });

  // Разбор ссылки через Open Graph (body: { url }; ответ { title, description, image, price } или null)
  api.post('/parse-link', requireInitData, async (req, res) => {
    try {
      const url = req.body && typeof req.body === 'object' ? String(req.body.url || '').trim() : '';
      if (!url) return res.status(400).json({ error: 'укажите url' });
      try {
        const u = new URL(url);
        if (u.protocol !== 'http:' && u.protocol !== 'https:') throw new Error('protocol');
      } catch (e) {
        return res.status(400).json({ error: 'url — должен быть корректным http(s) URL' });
      }

      let data = null;
      try {
        const { result } = await ogs({ url, timeout: 10000 });
        // OGS v6 отдаёт camelCase-ключи (ogTitle/ogImage); v4/v5 — title/images.
        // Поддерживаем оба формата.
        const images = Array.isArray(result.ogImage) ? result.ogImage
          : Array.isArray(result.images) ? result.images : [];
        const candidate = {
          title: result.ogTitle || result.title || null,
          description: result.ogDescription || result.description || null,
          image: images.length ? (images[0].url || null) : null,
          price: result.ogPriceAmount || result.price || null
        };
        // Что-то осмысленное нашлось?
        if (candidate.title || candidate.description || candidate.image) {
          data = candidate;
        }
      } catch (e) {
        // Сайт недоступен / не распарсен — не крашим, отдаём null
        console.error('/api/parse-link — OGS ошибка:', e.message || e);
      }
      res.json(data);
    } catch (err) {
      console.error('/api/parse-link — ошибка:', err.message);
      res.status(500).json({ error: 'ошибка сервера' });
    }
  });

  // --- Публичные эндпоинты (без авторизации) ---

  // Один подарок (публично: по чужим вишлистам работают бронирования)
  api.get('/wishlist/:id', async (req, res) => {
    try {
      const item = await WishlistItem.findById(req.params.id);
      if (!item) return res.status(404).json({ error: 'подарок не найден' });
      const reservedByName = await resolveReservedByName(item);
      res.json({ item: serializeItem(item, reservedByName) });
    } catch (err) {
      if (err.name === 'CastError') return res.status(404).json({ error: 'подарок не найден' });
      console.error('/api/wishlist/:id GET — ошибка:', err.message);
      res.status(500).json({ error: 'ошибка сервера' });
    }
  });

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