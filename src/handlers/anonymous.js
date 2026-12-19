const AnonymousMessage = require('../../models/AnonymousMessage');
const { renderMessageContent } = require('../services/messages');

/**
 * Анонимные сообщения:
 *  - ctx.session.fsm = { scene: 'anonCompose', recipientId } — набор сообщения;
 *  - ctx.session.fsm = { scene: 'anonReply', messageId } — ответ на полученное сообщение.
 * Отправителю и получателю бот виден только как отправитель/получатель;
 * сам текст доставляется анонимно (без указания отправителя).
 */

/** Уведомление получателю о новом анонимном сообщении */
async function notifyRecipient(bot, message) {
  try {
    await bot.telegram.sendMessage(
      message.recipient_id,
      '📬 Вам пришло анонимное сообщение! Откройте раздел «Уведомления».',
      {
        reply_markup: {
          inline_keyboard: [[
            { text: '🔔 Открыть уведомление', callback_data: `notif:view:${message._id}` }
          ]]
        }
      }
    );
  } catch (e) {
    // Получатель мог не запускать бота / заблокировать его — не критично
    console.error('Не удалось уведомить получателя:', e.message);
  }
}

/** Сохраняет анонимное сообщение и уведомляет получателя */
async function saveAnonymousMessage(ctx, content, contentType) {
  const fsm = ctx.session.fsm;
  const message = await AnonymousMessage.create({
    recipient_id: fsm.recipientId,
    sender_id: ctx.from.id,
    content_type: contentType,
    content
  });
  delete ctx.session.fsm;
  await ctx.reply('✅ Анонимное сообщение отправлено!');
  await notifyRecipient(ctx.bot, message);
}

module.exports = function registerAnonymous(bot) {
  // Кнопка «Написать анонимно» в чужом профиле
  bot.action(/^anon:start:(\d+)$/, async (ctx) => {
    const recipientId = Number(ctx.match[1]);
    if (recipientId === ctx.from.id) {
      await ctx.answerCbQuery('Нельзя писать анонимно самому себе', { show_alert: true });
      return;
    }
    await ctx.answerCbQuery();
    ctx.session.fsm = { scene: 'anonCompose', recipientId };
    await ctx.reply(
      '✉️ Анонимное сообщение.\nОтправьте текст, фото или видео — получатель не узнает, кто вы.'
    );
  });

  // Текст: набор сообщения или ответ
  bot.on('text', async (ctx, next) => {
    const fsm = ctx.session.fsm;
    if (!fsm) return next();

    if (fsm.scene === 'anonCompose') {
      await saveAnonymousMessage(ctx, ctx.message.text, 'text');
      return;
    }
    if (fsm.scene === 'anonReply') {
      const { handleReply } = require('./notifications');
      await handleReply(ctx, ctx.message.text, 'text');
      return;
    }
    return next();
  });

  // Фото: набор сообщения или ответ
  bot.on('photo', async (ctx, next) => {
    const fsm = ctx.session.fsm;
    if (!fsm) return next();
    if (fsm.scene === 'anonCompose' || fsm.scene === 'anonReply') {
      const photos = ctx.message.photo;
      const file_id = photos[photos.length - 1].file_id;
      if (fsm.scene === 'anonCompose') {
        await saveAnonymousMessage(ctx, file_id, 'photo');
      } else {
        const { handleReply } = require('./notifications');
        await handleReply(ctx, file_id, 'photo');
      }
      return;
    }
    return next();
  });

  // Видео: набор сообщения или ответ
  bot.on('video', async (ctx, next) => {
    const fsm = ctx.session.fsm;
    if (!fsm) return next();
    if (fsm.scene === 'anonCompose' || fsm.scene === 'anonReply') {
      const file_id = ctx.message.video.file_id;
      if (fsm.scene === 'anonCompose') {
        await saveAnonymousMessage(ctx, file_id, 'video');
      } else {
        const { handleReply } = require('./notifications');
        await handleReply(ctx, file_id, 'video');
      }
      return;
    }
    return next();
  });
};

module.exports.notifyRecipient = notifyRecipient;
module.exports.renderMessageContent = renderMessageContent;
