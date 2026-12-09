const { Schema, model } = require('mongoose');
const ref = (n) => ({ type: Schema.Types.ObjectId, ref: n });

// One collection for all three roles. Workers carry the extra profile fields.
const User = model('User', new Schema({
  name: { type: String, required: true, trim: true },
  email: { type: String, required: true, unique: true, lowercase: true },
  phone: String,
  password: { type: String, required: true },
  role: { type: String, enum: ['user', 'worker', 'admin'], default: 'user' },
  category: ref('Category'), district: { type: String, index: true }, area: String, experience: Number, price: Number, description: String,
  active: { type: Boolean, default: true },
  avgRating: { type: Number, default: 0 }, ratingCount: { type: Number, default: 0 },
}, { timestamps: true }));

const Category = model('Category', new Schema({ name: { type: String, required: true, unique: true } }));

const BookingSchema = new Schema({
  reference: { type: String, unique: true },
  user: ref('User'), worker: ref('User'), category: ref('Category'),
  date: Date, timeSlot: String, address: String, issue: String, price: Number,
  status: { type: String, default: 'pending',
    enum: ['pending', 'accepted', 'on_the_way', 'working', 'completed', 'rejected', 'cancelled'] },
  otp: String, otpTries: { type: Number, default: 0 },
  history: [{ status: String, by: ref('User'), note: String, at: { type: Date, default: Date.now } }],
}, { timestamps: true });
BookingSchema.index({ user: 1, createdAt: -1 });
BookingSchema.index({ worker: 1, date: 1 });
const Booking = model('Booking', BookingSchema);

const Review = model('Review', new Schema({
  booking: { ...ref('Booking'), unique: true }, user: ref('User'), worker: ref('User'),
  rating: { type: Number, min: 1, max: 5, required: true }, comment: String,
}, { timestamps: true }));

const NotificationSchema = new Schema({
  user: ref('User'), subject: String, text: String, read: { type: Boolean, default: false },
}, { timestamps: true });
NotificationSchema.index({ user: 1, createdAt: -1 });
const Notification = model('Notification', NotificationSchema);

module.exports = { User, Category, Booking, Review, Notification };
