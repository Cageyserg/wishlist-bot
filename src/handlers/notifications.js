const AnonymousMessage = require('../../models/AnonymousMessage');
const { anonMessageKeyboard } = require('../keyboards');
const { renderMessageContent, previewOf } = require('../services/messages');

/** Раздел «Уведомления»: список сообщений пользователю */
async function showNotificationsList(ctx, edit = false) {
  const messages = await AnonymousMessage.find({ recipient_id: ctx.from.id })
    .sort({ createdAt: -1 })
    .limit(20);

  if (messages.length === 0) {
    const text = '🔔 Уведомлений нет. Когда вам напишут анонимно, сообщение появится здесь.';
    if (edit && ctx.callbackQuery && ctx.callbackQuery.message) {
      try {
        await ctx.editMessageText(text, {
          reply_markup: { inline_keyboard: [[{ text: '◀️ В главное меню', callback_data: 'menu:main' }]] }
        });
        return;
      } catch (e) { /* шлём новое */ }
    }
    await ctx.reply(text);
    return;
  }

  const lines = messages.map((m, i) =>
    `${i + 1}. ${m.is_read ? '✅' : '📩'} ${previewOf(m)} — ${new Date(m.createdAt).toLocaleString('ru-RU')}`
  );
  const text = `🔔 Уведомления (последние ${messages.length}):\n\n${lines.join('\n')}\n\nНажмите на номер, чтобы открыть:`;

  // Кнопки-номера для просмотра каждого сообщения
  const rows = [];
  for (let i = 0; i < messages.length; i += 5) {
    rows.push(
      messages.slice(i, i + 5).map((m, j) => ({
        text: `${i + j + 1}`,
        callback_data: `notif:view:${m._id}`
      }))
    );
  }
  rows.push([{ text: '◀️ В главное меню', callback_data: 'menu:main' }]);

  const kb = { reply_markup: { inline_keyboard: rows } };
  if (edit && ctx.callbackQuery && ctx.callbackQuery.message) {
    try {
      await ctx.editMessageText(text, kb);
      return;
    } catch (e) { /* шлём новое */ }
  }
  await ctx.reply(text, kb);
}

/**
 * Полный просмотр сообщения + пометка прочитанным.
 * Экспортируется для использования из anonymous.js (кнопка в уведомлении).
 */
async function viewMessage(ctx, messageId) {
  const message = await AnonymousMessage.findById(messageId);
  if (!message) {
    await ctx.answerCbQuery('Сообщение не найдено');
    return;
  }
  if (message.recipient_id !== ctx.from.id) {
    await ctx.answerCbQuery('Это не ваше сообщение');
    return;
  }
  await ctx.answerCbQuery();

  // Помечаем прочитанным
  if (!message.is_read) {
    message.is_read = true;
    await message.save();
  }

  const header = '📩 Анонимное сообщение:';
  await renderMessageContent(ctx, {
    content_type: message.content_type,
    content: message.content,
    prefix: header + '\n\n'
  });
  await ctx.reply('Что дальше?', anonMessageKeyboard(message._id));
}

/**
 * Обработка ответа получателя на анонимное сообщение.
 * Вызывается из anonymous.js при fsm.scene === 'anonReply'.
 * Ответ уходит исходному отправителю и сохраняется в треде replies.
 */
async function handleReply(ctx, content, contentType) {
  const fsm = ctx.session.fsm;
  const message = await AnonymousMessage.findById(fsm.messageId);
  if (!message || message.recipient_id !== ctx.from.id) {
    delete ctx.session.fsm;
    await ctx.reply('😕 Сообщение не найдено.');
    return;
  }

  // Сохраняем ответ в тред
  message.replies.push({
    sender_is_recipient: true,
    content_type: contentType,
    content,
    date: new Date()
  });
  await message.save();
  delete ctx.session.fsm;
  await ctx.reply('✅ Ответ отправлен!');

  // Доставка ответа исходному отправителю
  try {
    const prefix = '💬 Ответ на ваше анонимное сообщение:\n\n';
    if (contentType === 'photo') {
      await ctx.telegram.sendPhoto(message.sender_id, content, { caption: prefix });
    } else if (contentType === 'video') {
      await ctx.telegram.sendVideo(message.sender_id, content, { caption: prefix });
    } else {
      await ctx.telegram.sendMessage(message.sender_id, prefix + content);
    }
  } catch (e) {
    console.error('Не удалось доставить ответ отправителю:', e.message);
  }
}

module.exports = function registerNotifications(bot) {
  // Список уведомлений
  bot.action('notif:list', async (ctx) => {
    await ctx.answerCbQuery();
    await showNotificationsList(ctx, true);
  });

  // Просмотр сообщения целиком
  bot.action(/^notif:view:(.+)$/, async (ctx) => {
    await viewMessage(ctx, ctx.match[1]);
  });

  // Начать ответ на сообщение
  bot.action(/^anon:reply:(.+)$/, async (ctx) => {
    const message = await AnonymousMessage.findById(ctx.match[1]);
    if (!message || message.recipient_id !== ctx.from.id) {
      await ctx.answerCbQuery('Сообщение не найдено');
      return;
    }
    await ctx.answerCbQuery();
    ctx.session.fsm = { scene: 'anonReply', messageId: message._id };
    await ctx.reply('💬 Введите ответ (текст, фото или видео). Он уйдёт отправителю этого анонимного сообщения.');
  });
};

module.exports.showNotificationsList = showNotificationsList;
module.exports.viewMessage = viewMessage;
module.exports.handleReply = handleReply;
