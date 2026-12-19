const User = require('../../models/User');

/**
 * Находит пользователя в БД по ctx.from или создаёт нового.
 * Возвращает документ User.
 */
async function ensureUser(ctx) {
  const { id: telegram_id, username, first_name } = ctx.from;
  const profile_link = username
    ? `https://t.me/${username}`
    : `tg://user?id=${telegram_id}`;

  let user = await User.findOne({ telegram_id });
  if (!user) {
    user = await User.create({ telegram_id, username, first_name, profile_link });
  } else {
    // Обновляем актуальные данные профиля
    let changed = false;
    if (user.username !== username) { user.username = username; changed = true; }
    if (user.first_name !== first_name) { user.first_name = first_name; changed = true; }
    if (user.profile_link !== profile_link) { user.profile_link = profile_link; changed = true; }
    if (changed) await user.save();
  }
  return user;
}

module.exports = { ensureUser };
