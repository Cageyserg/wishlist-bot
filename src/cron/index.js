/**
 * Cron-задачи (node-cron, таймзона Europe/Moscow).
 *
 * Подключение в bot.js после успешного подключения к MongoDB:
 *   initCronJobs(bot)
 *
 * Job 1 — вс 03:00: проверка ссылок вишлиста (HEAD, таймаут 10 с);
 *         404/5xx → is_available=false + уведомление владельца.
 * Job 2 — ежедневно 09:00: напоминание друзьям об именинниках
 *         (день рождения через 7 дней).
 */
const cron = require('node-cron');
const WishlistItem = require('../../models/WishlistItem');
const AnonymousMessage = require('../../models/AnonymousMessage');
const User = require('../../models/User');
const { getBotUsername } = require('../services/telegram');
const { notifyUnavailable } = require('../services/notifications');

const TIMEZONE = 'Europe/Moscow';
const HEAD_TIMEOUT_MS = 10000;
const BIRTHDAY_AHEAD_DAYS = 7;
const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * HEAD-запрос с таймаутом. Возвращает Response или бросает ошибку
 * (сеть/таймаут —caller решает, как реагировать).
 */
async function headRequest(url) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), HEAD_TIMEOUT_MS);
  try {
    return await fetch(url, { method: 'HEAD', redirect: 'follow', signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Job 1: все WishlistItem с непустым link → HEAD;
 * 404/5xx → is_available=false + sendMessage владельцу (при переходе
 * available → unavailable, чтобы не спамить каждую неделю).
 * 2xx/3xx → is_available=true (восстановление, без уведомления).
 */
async function checkAvailableLinks(bot) {
  const items = await WishlistItem.find({ link: { $nin: [null, ''] } });
  console.log(`[cron] проверка ссылок: ${items.length} элементов`);

  for (const item of items) {
    try {
      const res = await headRequest(item.link);
      const broken = res.status === 404 || res.status >= 500;

      if (broken) {
        if (item.is_available) {
          item.is_available = false;
          await item.save();
          // Уведомление владельца — через общий сервис (текст по спеке,
          // ошибки логируются внутри, cron-job не падает)
          await notifyUnavailable(bot, item);
        }
      } else if (res.status < 400 && !item.is_available) {
        // Ссылка снова работает — восстанавливаем доступность.
        item.is_available = true;
        await item.save();
      }
      // 405 и прочие коды, не 404/5xx, — не считаем подарком «недоступным».
    } catch (err) {
      // Сеть/таймаут/abort — ничего не меняем, просто логируем.
      console.error(`[cron] проверка ссылки ${item.link} не удалась:`, err.message);
    }
  }
}

/**
 * Job 2: пользователи с днём рождения через 7 дней.
 * Получатели — «друзья»: забронировавшие их подарки (reserved_by)
 * и писавшие анонимки (AnonymousMessage.sender_id), исключая самого
 * именинника.
 */
async function birthdayReminders(bot) {
  const target = new Date(Date.now() + BIRTHDAY_AHEAD_DAYS * DAY_MS);
  const users = await User.find({ birthday: { $ne: null } });
  const due = users.filter((u) => {
    const b = new Date(u.birthday);
    return b.getUTCMonth() === target.getUTCMonth() && b.getUTCDate() === target.getUTCDate();
  });
  if (!due.length) return;

  // username бота один раз на весь прогон (deep link на профиль именинника)
  let botUsername = '';
  try {
    botUsername = await getBotUsername(bot);
  } catch (e) {
    console.error('[cron] getMe не удался, deep link будет заменён profile_link:', e.message);
  }

  for (const u of due) {
    try {
      const [reservedBy, senders] = await Promise.all([
        WishlistItem.distinct('reserved_by', {
          owner_id: u.telegram_id,
          is_reserved: true,
          reserved_by: { $ne: null }
        }),
        AnonymousMessage.distinct('sender_id', {
          recipient_id: u.telegram_id,
          sender_id: { $ne: null }
        })
      ]);

      const friends = new Set([...reservedBy, ...senders]);
      friends.delete(u.telegram_id); // именинника себе не шлём
      if (!friends.size) continue;

      const name = u.username ? `@${u.username}` : (u.first_name || 'наш пользователь');
      const deepLink = botUsername
        ? `https://t.me/${botUsername}?start=view_${u.telegram_id}`
        : (u.profile_link || '');
      const text = `🎂 У ${name} через 7 дней день рождения! Посмотри вишлист: ${deepLink}`;

      for (const friendId of friends) {
        await bot.telegram.sendMessage(friendId, text).catch((e) =>
          console.error(`[cron] не удалось отправить напоминание ${friendId}:`, e.message)
        );
      }
      console.log(`[cron] ДР-напоминание: ${u.telegram_id}, получателей: ${friends.size}`);
    } catch (err) {
      console.error(`[cron] ДР-напоминание для ${u.telegram_id} не отправлено:`, err.message);
    }
  }
}

/**
 * Регистрирует cron-задачи. Вызывается один раз из bot.js
 * после подключения к MongoDB.
 * @param {import('telegraf').Telegraf} bot
 */
function initCronJobs(bot) {
  if (!bot || !bot.telegram) {
    throw new Error('initCronJobs: требуется экземпляр бота');
  }

  // Вс 03:00 MSK — проверка доступности ссылок
  cron.schedule(
    '0 3 * * 0',
    () => { checkAvailableLinks(bot).catch((e) => console.error('[cron] checkAvailableLinks:', e.message)); },
    { timezone: TIMEZONE }
  );

  // Ежедневно 09:00 MSK — напоминания о днях рождения
  cron.schedule(
    '0 9 * * *',
    () => { birthdayReminders(bot).catch((e) => console.error('[cron] birthdayReminders:', e.message)); },
    { timezone: TIMEZONE }
  );

  console.log('[cron] задачи зарегистрированы (Europe/Moscow)');
}

module.exports = { initCronJobs };