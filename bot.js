require('dotenv').config();

const express = require('express');
const mongoose = require('mongoose');
const { Telegraf, session } = require('telegraf');

const BOT_TOKEN = process.env.BOT_TOKEN;
const MONGODB_URI = process.env.MONGODB_URI;

if (!BOT_TOKEN) {
  console.error('Ошибка: BOT_TOKEN не задан в .env');
  process.exit(1);
}
if (!MONGODB_URI) {
  console.error('Ошибка: MONGODB_URI не задан в .env');
  process.exit(1);
}

// --- Express: keep-alive эндпоинт для UptimeRobot + Mini App ---
const app = express();
const PORT = process.env.PORT || 10000;

// /ping — keep-alive для UptimeRobot.
// / отдаёт Mini App (статика из public/ монтируется в mountWebapp ниже).
app.get('/ping', (req, res) => {
  res.status(200).send('pong');
});

app.listen(PORT, () => {
  console.log(`Express-сервер слушает порт ${PORT}`);
});

// --- Telegram-бот ---
const bot = new Telegraf(BOT_TOKEN);

// Сессии Telegraf (хранят FSM-состояние в ctx.session.fsm)
bot.use(session({ defaultSession: () => ({}) }));

// Хендлеры сценариев (порядок важен: FSM-хендлеры фильтруют по своей сцене)
require('./src/handlers/menu')(bot);          // /start (+ deep link), /menu, главное меню
require('./src/handlers/wishlist')(bot);      // FSM добавления подарка, «Мои подарки»
require('./src/handlers/profile')(bot);       // поиск пользователя, профиль, deep link, поделиться
require('./src/handlers/anonymous')(bot);     // анонимные сообщения (набор + ответы)
require('./src/handlers/notifications')(bot); // уведомления: список, просмотр, ответ
require('./src/handlers/commands')(bot);      // команды Блока Б, reply-меню, настройки, inline-режим

// --- Mini App: REST API /api/* + статика из public/ ---
const { mountWebapp } = require('./src/webapp');
mountWebapp(app, { bot });

// --- Cron-задачи (регистрация после подключения к MongoDB, см. start()) ---
const { initCronJobs } = require('./src/cron');

bot.launch().then(() => {
  console.log('Telegram-бот запущен');
}).catch((err) => {
  console.error('Не удалось запустить бота:', err);
});

// --- MongoDB ---
// Atlas M0 может "засыпать": первая попытка подключения иногда падает.
// Вместо завершения процесса повторяем подключение каждые 10 секунд.
async function start() {
  const RETRY_DELAY_MS = 10000;
  for (let attempt = 1; ; attempt++) {
    try {
      await mongoose.connect(MONGODB_URI);
      console.log('Подключение к MongoDB установлено');
      initCronJobs(bot); // cron стартует только с живой БД
      return;
    } catch (err) {
      console.error(`Попытка ${attempt}: ошибка подключения к MongoDB:`, err.message);
      console.log(`Повтор через ${RETRY_DELAY_MS / 1000} сек…`);
      await new Promise((resolve) => setTimeout(resolve, RETRY_DELAY_MS));
    }
  }
}
start();

// Остановка по сигналам (Render при выключении)
const stop = () => {
  bot.stop('SIGTERM');
  mongoose.connection.close().finally(() => process.exit(0));
};
process.once('SIGINT', stop);
process.once('SIGTERM', stop);

module.exports = { bot };
