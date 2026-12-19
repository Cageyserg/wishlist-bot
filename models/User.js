const mongoose = require('mongoose');

// Пользователь Telegram
const userSchema = new mongoose.Schema(
  {
    telegram_id: { type: Number, required: true, unique: true },
    username: { type: String },
    first_name: { type: String },
    profile_link: { type: String },
    birthday: { type: Date } // день рождения (устанавливается через Mini App)
  },
  { timestamps: true }
);

module.exports = mongoose.model('User', userSchema);
