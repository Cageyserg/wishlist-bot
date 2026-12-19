const mongoose = require('mongoose');

// Элемент вишлиста
const wishlistItemSchema = new mongoose.Schema(
  {
    owner_id: { type: Number, required: true }, // telegram_id владельца
    title: { type: String, required: true },
    link: { type: String },
    price: { type: String },
    photo_file_id: { type: String },
    description: { type: String }
  },
  { timestamps: true }
);

module.exports = mongoose.model('WishlistItem', wishlistItemSchema);
