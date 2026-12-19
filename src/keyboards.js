const { Markup } = require('telegraf');

// URL Mini App: из env MINI_APP_URL, иначе — боевой сервис на Render
const DEFAULT_MINI_APP_URL = 'https://wishlist-bot-rjzj.onrender.com';

function miniAppUrl() {
  return process.env.MINI_APP_URL || DEFAULT_MINI_APP_URL;
}

/** Главное меню бота */
function mainMenuKeyboard(unreadCount = 0) {
  const bell = unreadCount > 0 ? `🔔 Уведомления (${unreadCount})` : '🔔 Уведомления';
  const kb = Markup.inlineKeyboard([
    [Markup.button.callback('🎁 Мои подарки', 'wl:my')],
    [Markup.button.callback('👤 Мой профиль', 'profile:my')],
    [Markup.button.callback('🔍 Найти пользователя', 'profile:search')],
    [Markup.button.callback(bell, 'notif:list')]
  ]);
  // Reply-кнопка «🛍 Mini App» (KeyboardButton.web_app) — открывает Mini App
  kb.reply_markup.keyboard = [[Markup.button.webApp('🛍 Mini App', miniAppUrl())]];
  kb.reply_markup.resize_keyboard = true;
  return kb;
}

/** Кнопка «Пропустить» для шагов FSM вишлиста */
function skipKeyboard() {
  return Markup.inlineKeyboard([
    [Markup.button.callback('⏭ Пропустить', 'wl:skip')]
  ]);
}

/** Кнопки «Добавить подарок» + «В меню» (экран списка подарков) */
function giftsKeyboard() {
  return Markup.inlineKeyboard([
    [Markup.button.callback('➕ Добавить подарок', 'wl:add')],
    [Markup.button.callback('◀️ В главное меню', 'menu:main')]
  ]);
}

/** Кнопки под карточкой подарка */
function giftCardKeyboard() {
  return Markup.inlineKeyboard([
    [Markup.button.callback('🎁 Мои подарки', 'wl:my')],
    [Markup.button.callback('◀️ В главное меню', 'menu:main')]
  ]);
}

/**
 * Кнопки под профилем пользователя.
 * @param {boolean} isSelf — профиль свой или чужой
 * @param {number} recipientId — telegram_id владельца профиля (для анонимного сообщения)
 */
function profileKeyboard({ isSelf, recipientId }) {
  const rows = [];
  if (!isSelf) {
    rows.push([Markup.button.callback('✉️ Написать анонимно', `anon:start:${recipientId}`)]);
  }
  rows.push([Markup.button.callback('🔗 Поделиться профилем', `profile:share:${recipientId}`)]);
  rows.push([Markup.button.callback('◀️ В главное меню', 'menu:main')]);
  return Markup.inlineKeyboard(rows);
}

/** Кнопки под анонимным сообщением */
function anonMessageKeyboard(messageId) {
  return Markup.inlineKeyboard([
    [Markup.button.callback('💬 Ответить', `anon:reply:${messageId}`)],
    [Markup.button.callback('◀️ К уведомлениям', 'notif:list')],
    [Markup.button.callback('🏠 В главное меню', 'menu:main')]
  ]);
}

module.exports = {
  mainMenuKeyboard,
  skipKeyboard,
  giftsKeyboard,
  giftCardKeyboard,
  profileKeyboard,
  anonMessageKeyboard
};
