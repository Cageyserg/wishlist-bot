const crypto = require('crypto');
const { URLSearchParams } = require('url');

// Максимальный возраст initData: 24 часа (рекомендация Telegram)
const AUTH_DATE_MAX_AGE_SEC = 24 * 60 * 60;

/**
 * Проверяет подпись Telegram Web App initData (алгоритм из документации):
 *  1. secret_key = HMAC-SHA256(key="WebAppData", msg=BOT_TOKEN)
 *  2. data_check_string = все поля кроме hash, отсортированные по ключу,
 *     соединённые через "\n" (в формате key=value)
 *  3. hash = hex(HMAC-SHA256(key=secret_key, msg=data_check_string))
 *
 * @param {string} initData — строка initData из Telegram.WebApp.initData
 * @param {string} botToken — токен бота
 * @returns {{ ok: true, user: object } | { ok: false, error: string }}
 *          user — распарсенный объект пользователя из initData (id, first_name, username…)
 */
function validateInitData(initData, botToken) {
  if (!initData || typeof initData !== 'string') {
    return { ok: false, error: 'initData пуст' };
  }
  if (!botToken) {
    return { ok: false, error: 'BOT_TOKEN не задан на сервере' };
  }

  let params;
  try {
    params = new URLSearchParams(initData);
  } catch (e) {
    return { ok: false, error: 'initData не распознан' };
  }

  const hash = params.get('hash');
  if (!hash) {
    return { ok: false, error: 'в initData нет поля hash' };
  }

  // data_check_string: все поля кроме hash, отсортированные по ключу
  const entries = [];
  for (const [key, value] of params.entries()) {
    if (key !== 'hash') entries.push([key, value]);
  }
  entries.sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
  const dataCheckString = entries.map(([k, v]) => `${k}=${v}`).join('\n');

  const secretKey = crypto
    .createHmac('sha256', 'WebAppData')
    .update(botToken)
    .digest();
  const computedHash = crypto
    .createHmac('sha256', secretKey)
    .update(dataCheckString)
    .digest('hex');

  // Сравнение в constante time (защита от timing-атак)
  const a = Buffer.from(hash, 'utf8');
  const b = Buffer.from(computedHash, 'utf8');
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
    return { ok: false, error: 'подпись initData неверна' };
  }

  // Проверка свежести auth_date
  const authDate = Number(params.get('auth_date'));
  if (!Number.isInteger(authDate) || authDate <= 0) {
    return { ok: false, error: 'в initData нет корректного auth_date' };
  }
  const nowSec = Math.floor(Date.now() / 1000);
  if (nowSec - authDate > AUTH_DATE_MAX_AGE_SEC) {
    return { ok: false, error: 'initData устарела (auth_date старше 24 часов)' };
  }
  if (authDate > nowSec + 300) {
    return { ok: false, error: 'auth_date из будущего' };
  }

  // Пользователь
  let user = null;
  const userRaw = params.get('user');
  if (userRaw) {
    try {
      user = JSON.parse(userRaw);
    } catch (e) {
      user = null;
    }
  }
  if (!user || !Number.isInteger(user.id) || user.id <= 0) {
    return { ok: false, error: 'в initData нет корректного пользователя' };
  }

  return { ok: true, user };
}

module.exports = { validateInitData, AUTH_DATE_MAX_AGE_SEC };