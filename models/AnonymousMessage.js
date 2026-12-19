const mongoose = require('mongoose');

// Ответ в треде анонимного сообщения
const replySchema = new mongoose.Schema(
  {
    sender_is_recipient: { type: Boolean, required: true }, // true — пишет получатель (т.е. "автор" сообщения)
    content_type: { type: String, enum: ['text', 'photo', 'video'], required: true },
    content: { type: String }, // текст или file_id медиа
    date: { type: Date, default: Date.now }
  },
  { _id: false }
);

// Анонимное сообщение получатель <- отправитель
const anonymousMessageSchema = new mongoose.Schema(
  {
    recipient_id: { type: Number, required: true }, // telegram_id получателя
    sender_id: { type: Number }, // telegram_id отправителя (анонимен, но для треда нужен)
    content_type: { type: String, enum: ['text', 'photo', 'video'], required: true },
    content: { type: String },
    is_read: { type: Boolean, default: false },
    replies: [replySchema]
  },
  { timestamps: true }
);

module.exports = mongoose.model('AnonymousMessage', anonymousMessageSchema);
