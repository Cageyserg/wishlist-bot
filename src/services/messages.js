/**
 * Отрисовка контента AnonymousMessage в чат: текст / фото / видео.
 * @param {import('telegraf').Context} ctx
 * @param {{content_type: string, content: string, prefix?: string}} msg
 */
async function renderMessageContent(ctx, msg) {
  const prefix = msg.prefix || '';
  switch (msg.content_type) {
    case 'photo':
      return ctx.replyWithPhoto(msg.content, { caption: prefix });
    case 'video':
      return ctx.replyWithVideo(msg.content, { caption: prefix });
    default:
      return ctx.reply(prefix + (msg.content || ''));
  }
}

/** Короткое превью сообщения для списка уведомлений */
function previewOf(msg) {
  switch (msg.content_type) {
    case 'photo': return '📷 Фото';
    case 'video': return '🎬 Видео';
    default: {
      const t = (msg.content || '').replace(/\s+/g, ' ').trim();
      return t.length > 30 ? t.slice(0, 30) + '…' : t;
    }
  }
}

module.exports = { renderMessageContent, previewOf };
