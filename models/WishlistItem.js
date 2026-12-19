const mongoose = require('mongoose');

// Элемент вишлиста
const wishlistItemSchema = new mongoose.Schema(
  {
    owner_id: { type: Number, required: true }, // telegram_id владельца
    title: { type: String, required: true },
    link: { type: String },
    price: { type: String },
    photo_file_id: { type: String }, // file_id главного фото (совместимость со старой версией)
    photos: { type: [String], default: [] }, // file_id фото галереи Mini App
    description: { type: String },
    // --- Бронирование ---
    is_reserved: { type: Boolean, default: false },
    reserved_by: { type: Number, default: null }, // telegram_id забронировавшего
    reserved_at: { type: Date },
    reservation_expires_at: { type: Date },
    // --- Доступность (проверяется cron-задачей) ---
    is_available: { type: Boolean, default: true },
    // --- Классификация (Mini App) ---
    category: {
      type: String,
      enum: ['tech', 'books', 'clothes', 'home', 'hobby', 'other'],
      default: 'other'
    },
    priority: {
      type: String,
      enum: ['must_have', 'would_like', 'just_idea'],
      default: 'would_like'
    }
  },
  { timestamps: true }
);

module.exports = mongoose.model('WishlistItem', wishlistItemSchema);
