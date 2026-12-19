/**
 * Смоук-тест Mini App API без запуска Telegram-бота.
 *
 * Поднимает Express так же, как bot.js (ping + mountWebapp), и проверяет:
 *   - GET /ping            → pong
 *   - статика              → / , /app.js , /styles.css отдают 200
 *   - 401 без initData     → /api/me , /api/wishlist (GET/POST/PATCH/DELETE)
 *   - 401 с неверной подписью initData
 *   - публичные /api/user/* (только чтение; тестовые данные не пишутся)
 *   - валидация initData   → валидная подпись проходит, подделанная/старая — нет
 *
 * Запуск: node scripts/smoke-webapp.js
 */
require('dotenv').config();

const crypto = require('crypto');
const express = require('express');
const mongoose = require('mongoose');

const { mountWebapp } = require('../src/webapp');
const { validateInitData } = require('../src/services/initdata');

const PORT = 34567;
const BASE = `http://127.0.0.1:${PORT}`;

let passed = 0;
let failed = 0;

function check(name, cond, extra) {
  if (cond) {
    passed++;
    console.log(`  ✅ ${name}`);
  } else {
    failed++;
    console.error(`  ❌ ${name}${extra ? ` — ${extra}` : ''}`);
  }
}

/** Собирает валидную initData-строку (как это делает Telegram) */
function buildInitData({ id = 123456789, first_name = 'Smoke', username = 'smoke_user', authDate = null, tamper = false } = {}) {
  const user = JSON.stringify({ id, first_name, username, language_code: 'ru' });
  const fields = {
    auth_date: String(authDate ?? Math.floor(Date.now() / 1000)),
    query_id: 'smoke-test-query-id',
    user
  };
  const dataCheckString = Object.keys(fields).sort().map((k) => `${k}=${fields[k]}`).join('\n');
  const secret = crypto.createHmac('sha256', 'WebAppData').update(process.env.BOT_TOKEN).digest();
  let hash = crypto.createHmac('sha256', secret).update(dataCheckString).digest('hex');
  if (tamper) hash = hash.split('').reverse().join(''); // гарантированно другой хэш
  const params = new URLSearchParams({ ...fields, hash });
  return params.toString();
}

async function main() {
  // --- Express-приложение как в bot.js (без бота: bot не передаём) ---
  const app = express();
  app.get('/ping', (req, res) => res.status(200).send('pong'));
  mountWebapp(app, {});

  const server = app.listen(PORT);
  await new Promise((resolve) => server.once('listening', resolve));
  console.log(`Смоук-сервер слушает ${BASE}`);

  // --- Подключение к MongoDB (только чтение публичных эндпоинтов) ---
  try {
    await mongoose.connect(process.env.MONGODB_URI, { serverSelectionTimeoutMS: 8000 });
    console.log('MongoDB подключена');
  } catch (err) {
    console.error('MongoDB недоступна, публичные эндпоинты будут проверены без БД:', err.message);
  }

  const get = (p) => fetch(BASE + p);

  // 1. Keep-alive
  let res = await get('/ping');
  check('GET /ping → 200 pong', res.status === 200 && (await res.text()) === 'pong');

  // 2. Статика
  res = await get('/');
  const html = await res.text();
  check('GET / → 200 index.html', res.status === 200 && html.includes('Wishlist') && html.includes('app.js'));
  res = await get('/app.js');
  check('GET /app.js → 200 JS', res.status === 200 && (await res.text()).includes('initData'));
  res = await get('/styles.css');
  check('GET /styles.css → 200 CSS', res.status === 200 && (await res.text()).includes('--button'));

  // 3. 401 без initData
  for (const [method, path] of [
    ['GET', '/api/me'],
    ['GET', '/api/wishlist'],
    ['POST', '/api/wishlist'],
    ['PATCH', '/api/wishlist/000000000000000000000000'],
    ['DELETE', '/api/wishlist/000000000000000000000000']
  ]) {
    res = await fetch(BASE + path, { method, headers: { 'Content-Type': 'application/json' }, body: method === 'GET' || method === 'DELETE' ? undefined : '{}' });
    check(`${method} ${path} без initData → 401`, res.status === 401);
  }

  // 4. 401 с неверной подписью
  const badInit = buildInitData({ tamper: true });
  res = await fetch(BASE + '/api/me', { headers: { Authorization: `tma ${badInit}` } });
  check('GET /api/me с неверной подписью → 401', res.status === 401);

  // 4b. 401 с устаревшей auth_date (25 часов назад)
  const staleInit = buildInitData({ authDate: Math.floor(Date.now() / 1000) - 25 * 3600 });
  res = await fetch(BASE + '/api/me', { headers: { Authorization: `tma ${staleInit}` } });
  check('GET /api/me со старым auth_date → 401', res.status === 401);

  // 5. Валидация initData (прямой вызов)
  const goodInit = buildInitData();
  const good = validateInitData(goodInit, process.env.BOT_TOKEN);
  check('validateInitData: валидная подпись → ok', good.ok === true && good.user && good.user.id === 123456789);
  const bad = validateInitData(buildInitData({ tamper: true }), process.env.BOT_TOKEN);
  check('validateInitData: подделанный hash → !ok', bad.ok === false);
  const stale = validateInitData(buildInitData({ authDate: Math.floor(Date.now() / 1000) - 25 * 3600 }), process.env.BOT_TOKEN);
  check('validateInitData: auth_date 25ч назад → !ok', stale.ok === false);
  const noUser = validateInitData(new URLSearchParams({ auth_date: String(Math.floor(Date.now() / 1000)) }).toString(), process.env.BOT_TOKEN);
  check('validateInitData: без поля user → !ok', noUser.ok === false);

  // 6. Публичные эндпоинты (без авторизации).
  //    Если БД недоступна — подменяем findOne/find заглушками, чтобы
  //    проверить маршрутизацию и сериализацию без записи в боевую БД.
  const dbOnline = mongoose.connection.readyState === 1;
  if (!dbOnline) {
    const User = require('../models/User');
    const WishlistItem = require('../models/WishlistItem');
    User.findOne = async (q) => {
      // эмулируем: существует только пользователь с telegram_id 555
      if (q && q.telegram_id === 555) {
        return { telegram_id: 555, username: 'stub_user', first_name: 'Stub', profile_link: 'https://t.me/stub_user' };
      }
      if (q && q.username) return null;
      return null;
    };
    WishlistItem.find = () => ({ sort: async () => ([{ _id: 'stubid', owner_id: 555, title: 'Stub gift', link: '', price: '', description: '' }]) });
    console.log('  ℹ️ MongoDB недоступна — публичные эндпоинты проверяются с заглушками моделей');
  }
  res = await get('/api/user/999999999999');
  const pubJson = await res.json().catch(() => ({}));
  check('GET /api/user/999999999999 (нет такого) → 404', res.status === 404, JSON.stringify(pubJson));
  res = await get('/api/user/username/no_such_user_xyz');
  check('GET /api/user/username/no_such_user_xyz → 404', res.status === 404);
  if (!dbOnline) {
    res = await get('/api/user/555');
    const stubJson = await res.json().catch(() => ({}));
    check('GET /api/user/555 (заглушка) → 200 с user+wishlist',
      res.status === 200 && stubJson.user && stubJson.user.telegram_id === 555 && Array.isArray(stubJson.wishlist) && stubJson.wishlist.length === 1,
      JSON.stringify(stubJson));
  }
  res = await get('/api/user/abc');
  check('GET /api/user/abc (не число) → 400', res.status === 400);
  res = await get('/api/user/-5');
  check('GET /api/user/-5 → 400', res.status === 400);

  // 7. Неизвестный /api/* → JSON 404
  res = await get('/api/nope');
  const nopeJson = await res.json().catch(() => ({}));
  check('GET /api/nope → 404 JSON', res.status === 404 && typeof nopeJson.error === 'string');

  // 8. Полный аутентифицированный поток (CRUD с записью в БД) не проверяем:
  //    смоук-тест не должен писать в боевую MongoDB. Валидность подписи
  //    покрыта прямыми вызовами validateInitData выше (п.5).

  console.log(`\nИтог: ${passed} прошло, ${failed} провалено`);
  server.close();
  await mongoose.disconnect().catch(() => {});
  process.exit(failed ? 1 : 0);
}

main().catch((err) => {
  console.error('Смоук-тест упал с ошибкой:', err);
  process.exit(1);
});