require('dotenv').config();
const express = require('express');
const cors = require('cors');
const mongoose = require('mongoose');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const { User, Category, Booking, Review, Notification } = require('./models');

const app = express();
app.use(cors({ origin: process.env.CLIENT_ORIGIN || '*' }));
app.use(require('compression')());
app.use(express.json());
// serves the built frontend (see start-fast.bat)
const dist = require('path').join(__dirname, '../frontend/dist');
app.use(express.static(dist, { setHeaders: (res, p) => p.includes('assets') && res.setHeader('Cache-Control', 'public, max-age=31536000, immutable') }));

const h = (fn) => (req, res, next) => fn(req, res, next).catch(next);
const fail = (msg, code = 400) => Object.assign(new Error(msg), { code });
const sign = (u) => jwt.sign({ id: u._id }, process.env.JWT_SECRET, { expiresIn: '7d' });
const safe = (u) => ({ id: u._id, name: u.name, email: u.email, phone: u.phone, role: u.role, district: u.district });
const dayBounds = (str) => {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(str || ''));
  if (!m) return null;
  const start = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3], 0, 0, 0, 0));
  const end = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3], 23, 59, 59, 999));
  return { start, end };
};
const PHONE = /^[0-9+\- ]{10,15}$/;
const EMAIL = /^\S+@\S+\.\S+$/;

// ---------- Email + in-app notification ----------
let mailer = null;
if (process.env.SMTP_HOST) {
  try {
    mailer = require('nodemailer').createTransport({
      host: process.env.SMTP_HOST, port: +process.env.SMTP_PORT || 587,
      auth: { user: process.env.SMTP_USER, pass: process.env.SMTP_PASS },
    });
  } catch (e) { console.log('Mail disabled:', e.message); }
}
const notify = async (to, subject, text) => {
  if (!to) return;
  await Notification.create({ user: to._id, subject, text });
  console.log(`[EMAIL -> ${to.email}] ${subject}`);
  if (mailer) mailer.sendMail({ from: process.env.MAIL_FROM || process.env.SMTP_USER, to: to.email, subject, text })
    .catch((e) => console.log('Mail failed:', e.message));
};

// ---------- Auth (role is always read from the database) ----------
const auth = (...roles) => h(async (req, res, next) => {
  const t = (req.headers.authorization || '').replace('Bearer ', '');
  try { req.auth = jwt.verify(t, process.env.JWT_SECRET); } catch { throw fail('Please log in', 401); }
  req.user = await User.findById(req.auth.id);
  if (!req.user || req.user.active === false) throw fail('Account not available', 401);
  if (roles.length && !roles.includes(req.user.role)) throw fail('Not allowed', 403);
  next();
});

app.post('/api/auth/register', h(async (req, res) => {
  const { name, email, phone, password } = req.body;
  if (!name || !EMAIL.test(email || '')) throw fail('Enter a name and a valid email');
  if (!PHONE.test(phone || '')) throw fail('Enter a valid mobile number');
  if (!password || password.length < 6) throw fail('Password must be at least 6 characters');
  if (await User.exists({ email: email.toLowerCase() })) throw fail('Email is already registered');
  const user = await User.create({ name, email, phone, role: 'user', password: await bcrypt.hash(password, 10) });
  res.status(201).json({ token: sign(user), user: safe(user) });
}));
app.post('/api/auth/login', h(async (req, res) => {
  const u = await User.findOne({ email: (req.body.email || '').toLowerCase() });
  if (!u || u.active === false || !(await bcrypt.compare(req.body.password || '', u.password))) throw fail('Incorrect email or password', 401);
  res.json({ token: sign(u), user: safe(u) });
}));
app.get('/api/auth/me', auth(), (req, res) => res.json(safe(req.user)));

// ---------- Public: categories and workers ----------
app.get('/api/categories', h(async (req, res) => res.json(await Category.find().sort('name'))));

app.get('/api/workers/stats', h(async (req, res) => {
  const [totalWorkers, byDistrict, byCategory, totalCompleted] = await Promise.all([
    User.countDocuments({ role: 'worker', active: true }),
    User.aggregate([{ $match: { role: 'worker', active: true, district: { $ne: null } } }, { $group: { _id: '$district', n: { $sum: 1 } } }]),
    User.aggregate([{ $match: { role: 'worker', active: true, category: { $ne: null } } }, { $group: { _id: '$category', n: { $sum: 1 } } }]),
    Booking.countDocuments({ status: 'completed' }),
  ]);
  res.json({
    totalWorkers,
    totalCompleted,
    byDistrict: Object.fromEntries(byDistrict.map((d) => [d._id, d.n])),
    byCategory: Object.fromEntries(byCategory.map((c) => [String(c._id), c.n])),
  });
}));

app.get('/api/workers', h(async (req, res) => {
  const { district, area, category, q, minRating, minPrice, maxPrice, minExp, date, timeSlot, sort } = req.query;
  const f = { role: 'worker', active: true };
  if (district) f.district = String(district);
  if (area) {
    const ar = new RegExp(String(area).replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i');
    f.area = ar;
  }
  if (category) f.category = category;
  if (minRating) f.avgRating = { $gte: +minRating };
  if (minExp) f.experience = { $gte: +minExp };
  if (minPrice !== undefined && minPrice !== '' || maxPrice !== undefined && maxPrice !== '') {
    f.price = {};
    if (minPrice !== undefined && minPrice !== '') f.price.$gte = +minPrice;
    if (maxPrice !== undefined && maxPrice !== '') f.price.$lte = +maxPrice;
  }
  if (q) {
    const r = new RegExp(q.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i');
    f.$or = [{ name: r }, { area: r }, { district: r }, { description: r }];
  }
  if (date) {
    const bounds = dayBounds(date);
    if (bounds) {
      const bf = { date: { $gte: bounds.start, $lte: bounds.end }, status: { $in: ['accepted', 'on_the_way', 'working'] } };
      if (timeSlot) {
        bf.timeSlot = String(timeSlot);
        const busyIds = await Booking.distinct('worker', bf);
        if (busyIds.length) f._id = { $nin: busyIds };
      } else {
        const grouped = await Booking.aggregate([
          { $match: bf },
          { $group: { _id: '$worker', slots: { $addToSet: '$timeSlot' } } },
          { $match: { 'slots.3': { $exists: true } } },
        ]);
        if (grouped.length) f._id = { $nin: grouped.map((g) => g._id) };
      }
    }
  }
  const orderMap = {
    price: { price: 1, avgRating: -1 },
    price_desc: { price: -1, avgRating: -1 },
    rating: { avgRating: -1, ratingCount: -1 },
    experience: { experience: -1, avgRating: -1 },
    reviews: { ratingCount: -1, avgRating: -1 },
  };
  const order = orderMap[sort] || orderMap.rating;
  const [workers, doneCounts] = await Promise.all([
    User.find(f).select('name district area experience price description avgRating ratingCount category').populate('category').sort(order).lean(),
    Booking.aggregate([{ $match: { status: 'completed' } }, { $group: { _id: '$worker', n: { $sum: 1 } } }]),
  ]);
  const doneMap = Object.fromEntries(doneCounts.map((c) => [String(c._id), c.n]));
  res.json(workers.map((w) => ({ ...w, completedJobs: doneMap[String(w._id)] || 0 })));
}));

app.get('/api/workers/:id/availability', h(async (req, res) => {
  const bounds = dayBounds(req.query.date);
  if (!bounds) return res.json({ bookedSlots: [], pendingSlots: [] });
  const list = await Booking.find({
    worker: req.params.id,
    date: { $gte: bounds.start, $lte: bounds.end },
    status: { $in: ['pending', 'accepted', 'on_the_way', 'working'] },
  }).select('timeSlot status').lean();
  const bookedSlots = [...new Set(list.filter((b) => b.status !== 'pending').map((b) => b.timeSlot))];
  const pendingSlots = [...new Set(list.filter((b) => b.status === 'pending').map((b) => b.timeSlot))];
  res.json({ bookedSlots, pendingSlots });
}));

app.get('/api/workers/:id/reviews', h(async (req, res) =>
  res.json(await Review.find({ worker: req.params.id }).populate('user', 'name').sort('-createdAt'))));

// ---------- Admin: workers, categories, overview ----------
app.get('/api/admin/workers', auth('admin'), h(async (req, res) =>
  res.json(await User.find({ role: 'worker' }).select('-password').populate('category').sort('-createdAt'))));

const workerFields = async (b, creating) => {
  const { name, email, phone, category, district, area, experience, price, description, password } = b;
  if (!district) throw fail('Choose a district');
  if (!name || !EMAIL.test(email || '') || !category || !(price >= 0)) throw fail('Name, valid email, category and price are required');
  if (!PHONE.test(phone || '')) throw fail('Enter a valid mobile number');
  if (creating && (!password || password.length < 6)) throw fail('Password must be at least 6 characters');
  const d = { name, email, phone, category, district, area, experience, price, description };
  if (password) d.password = await bcrypt.hash(password, 10);
  return d;
};
app.post('/api/admin/workers', auth('admin'), h(async (req, res) => {
  const d = await workerFields(req.body, true);
  if (await User.exists({ email: d.email.toLowerCase() })) throw fail('Email is already registered');
  const w = await User.create({ ...d, role: 'worker' });
  res.status(201).json(safe(w));
}));
app.put('/api/admin/workers/:id', auth('admin'), h(async (req, res) => {
  const d = await workerFields(req.body, false);
  if (typeof req.body.active === 'boolean') d.active = req.body.active;
  res.json(await User.findOneAndUpdate({ _id: req.params.id, role: 'worker' }, d, { new: true }).select('-password'));
}));
const rate = async (worker) => {
  const all = await Review.find({ worker });
  await User.findByIdAndUpdate(worker, { ratingCount: all.length, avgRating: all.length ? +(all.reduce((s, x) => s + x.rating, 0) / all.length).toFixed(1) : 0 });
};
const tellAdmins = async (subject, text) => {
  const admins = await User.find({ role: 'admin' }).select('_id');
  await Notification.insertMany(admins.map((a) => ({ user: a._id, subject, text })));
};
const purge = async (filter) => {
  const list = await Booking.find(filter).populate('user', 'email').populate('worker', 'email');
  const ids = list.map((b) => b._id);
  await Review.deleteMany({ booking: { $in: ids } });
  await Booking.deleteMany({ _id: { $in: ids } });
  for (const b of list) {
    if (!['pending', 'accepted', 'on_the_way', 'working'].includes(b.status)) continue;
    for (const to of [b.user, b.worker]) await notify(to, 'Booking removed', `Booking ${b.reference} was removed by the admin.`);
  }
  for (const w of new Set(list.map((b) => b.worker?._id).filter(Boolean).map(String))) await rate(w);
};
app.patch('/api/admin/workers/:id/active', auth('admin'), h(async (req, res) => {
  await User.updateOne({ _id: req.params.id, role: 'worker' }, { active: !!req.body.active });
  res.json({ ok: true });
}));
app.delete('/api/admin/workers/:id', auth('admin'), h(async (req, res) => {
  const w = await User.findOne({ _id: req.params.id, role: 'worker' });
  if (!w) throw fail('Worker not found', 404);
  await purge({ worker: w._id });
  await Notification.deleteMany({ user: w._id });
  await w.deleteOne();
  res.json({ ok: true });
}));
app.delete('/api/admin/bookings/:id', auth('admin'), h(async (req, res) => {
  await purge({ _id: req.params.id });
  res.json({ ok: true });
}));
app.delete('/api/admin/bookings', auth('admin'), h(async (req, res) => {
  if (req.body.confirm !== 'DELETE') throw fail('Confirmation required');
  await purge({});
  res.json({ ok: true });
}));

app.post('/api/admin/categories', auth('admin'), h(async (req, res) => {
  if (!req.body.name) throw fail('Category name is required');
  res.status(201).json(await Category.create({ name: req.body.name }));
}));
app.delete('/api/admin/categories/:id', auth('admin'), h(async (req, res) => {
  if (await User.exists({ category: req.params.id })) throw fail('Move or remove the workers in this category first');
  await Category.findByIdAndDelete(req.params.id);
  res.json({ ok: true });
}));

app.get('/api/admin/overview', auth('admin'), h(async (req, res) => {
  const [users, workers, bookings, groups, rev] = await Promise.all([
    User.find({ role: 'user' }).select('-password').sort('-createdAt'),
    User.countDocuments({ role: 'worker' }), Booking.countDocuments(),
    Booking.aggregate([{ $group: { _id: '$status', n: { $sum: 1 } } }]),
    Booking.aggregate([{ $group: { _id: '$status', total: { $sum: '$price' } } }]),
  ]);
  const revMap = Object.fromEntries(rev.map((r) => [r._id, r.total]));
  const completedRevenue = revMap.completed || 0;
  const pipelineRevenue = (revMap.accepted || 0) + (revMap.on_the_way || 0) + (revMap.working || 0) + (revMap.pending || 0);
  res.json({ users, workers, bookings, completedRevenue, pipelineRevenue, byStatus: Object.fromEntries(groups.map((g) => [g._id, g.n])) });
}));

// ---------- Bookings ----------
const OPEN = ['accepted', 'on_the_way', 'working', 'completed']; // contact details visible
const FLOW = { pending: ['accepted', 'rejected', 'cancelled'], accepted: ['on_the_way', 'working', 'cancelled'], on_the_way: ['working', 'cancelled'] };
const ALLOWED = { user: ['cancelled'], worker: ['accepted', 'rejected', 'on_the_way', 'working'], admin: ['cancelled'] };
const LIVE = ['pending', 'accepted', 'on_the_way', 'working'];

const view = (b, role) => {
  const o = b.toObject();
  const open = OPEN.includes(o.status);
  if (role === 'user') {
    if (!open && o.worker) o.worker = { _id: o.worker._id, name: o.worker.name };
    if (!['accepted', 'on_the_way', 'working'].includes(o.status)) delete o.otp;
  }
  if (role === 'worker') {
    if (!open && o.user) o.user = { _id: o.user._id, name: o.user.name };
    delete o.otp;
  }
  delete o.otpTries;
  return o;
};
const populate = (q) => q.populate('category', 'name').populate('worker', 'name email phone').populate('user', 'name email phone');

app.post('/api/bookings', auth('user'), h(async (req, res) => {
  const { workerId, date, timeSlot, address, issue } = req.body;
  const worker = await User.findOne({ _id: workerId, role: 'worker', active: true });
  if (!worker) throw fail('Worker not available', 404);
  if (!date || !timeSlot || !address || !issue) throw fail('Date, time, address and issue are required');
  const bounds = dayBounds(date);
  const d = bounds ? bounds.start : new Date(date);
  const today = new Date(); today.setHours(0, 0, 0, 0);
  const todayUtc = new Date(Date.UTC(today.getFullYear(), today.getMonth(), today.getDate()));
  if (isNaN(d) || d < todayUtc) throw fail('Choose a date that is today or later');
  const dateFilter = bounds ? { $gte: bounds.start, $lte: bounds.end } : d;
  if (await Booking.exists({ user: req.user._id, worker: worker._id, date: dateFilter, timeSlot, status: { $in: LIVE } }))
    throw fail('You already requested this worker for that slot');
  if (await Booking.exists({ worker: worker._id, date: dateFilter, timeSlot, status: { $in: ['accepted', 'on_the_way', 'working'] } }))
    throw fail('This worker is already booked for that slot. Pick another time.');
  const b = await Booking.create({
    reference: 'LSB-' + Date.now().toString(36).toUpperCase() + Math.floor(Math.random() * 90 + 10),
    user: req.user._id, worker: worker._id, category: worker.category, price: worker.price,
    date: d, timeSlot, address, issue, otp: String(Math.floor(1000 + Math.random() * 9000)),
    history: [{ status: 'pending', by: req.user._id, note: 'Request sent to worker' }],
  });
  await notify(worker, `New booking request ${b.reference}`,
    `${req.user.name} requested you on ${d.toLocaleDateString()} (${timeSlot}). Issue: ${issue}. Log in to accept or reject.`);
  await tellAdmins(`New booking ${b.reference}`, `${req.user.name} booked ${worker.name}.`);
  res.status(201).json({ reference: b.reference });
}));

app.get('/api/bookings', auth('user', 'worker', 'admin'), h(async (req, res) => {
  const f = req.user.role === 'user' ? { user: req.user._id } : req.user.role === 'worker' ? { worker: req.user._id } : {};
  const list = await populate(Booking.find(f).sort('-createdAt'));
  const rated = new Set((await Review.find({ booking: { $in: list.map((b) => b._id) } })).map((r) => String(r.booking)));
  res.json(list.map((b) => ({ ...view(b, req.user.role), reviewed: rated.has(String(b._id)) })));
}));

const loadFor = async (req) => {
  const b = await Booking.findById(req.params.id).populate('user', 'name email').populate('worker', 'name email');
  if (!b) throw fail('Booking not found', 404);
  const r = req.user.role;
  if ((r === 'user' && String(b.user._id) !== String(req.user._id)) || (r === 'worker' && String(b.worker._id) !== String(req.user._id)))
    throw fail('Not allowed', 403);
  return b;
};

app.patch('/api/bookings/:id/status', auth('user', 'worker', 'admin'), h(async (req, res) => {
  const { status, note } = req.body;
  const b = await loadFor(req);
  if (!ALLOWED[req.user.role].includes(status)) throw fail('Not allowed', 403);
  if (!(FLOW[b.status] || []).includes(status)) throw fail(`Cannot change from ${b.status} to ${status}`);
  if (['cancelled', 'rejected'].includes(status) && !note) throw fail('Please add a reason');
  b.status = status;
  b.history.push({ status, by: req.user._id, note });
  await b.save();
  const text = `Booking ${b.reference} is now "${status.replace(/_/g, ' ')}"${note ? `: ${note}` : ''}.`;
  if (req.user.role === 'worker') await notify(b.user, `Booking ${status.replace(/_/g, ' ')}`, text + ` Worker: ${b.worker.name}.`);
  else await notify(b.worker, `Booking ${status}`, text);
  await tellAdmins(`Booking ${status.replace(/_/g, ' ')}`, text);
  res.json({ ok: true });
}));

// Zomato/Swiggy-style: the worker can finish only with the OTP the customer holds
app.post('/api/bookings/:id/complete', auth('worker'), h(async (req, res) => {
  const b = await loadFor(req);
  if (b.status !== 'working') throw fail('Start the work first, then finish with the OTP');
  if (b.otpTries >= 5) throw fail('Too many wrong OTPs. Please contact the admin.');
  if (String(req.body.otp || '').trim() !== b.otp) {
    b.otpTries += 1; await b.save();
    throw fail(`Wrong OTP. ${5 - b.otpTries} attempts left.`);
  }
  b.status = 'completed';
  b.history.push({ status: 'completed', by: req.user._id, note: 'Verified with customer OTP' });
  await b.save();
  await notify(b.user, 'Work completed', `Booking ${b.reference} was completed. Please rate ${b.worker.name}.`);
  await tellAdmins('Work completed', `Booking ${b.reference} was completed by ${b.worker.name}.`);
  res.json({ ok: true });
}));

// ---------- Reviews and notifications ----------
app.post('/api/reviews', auth('user'), h(async (req, res) => {
  const { bookingId, rating, comment } = req.body;
  const b = await Booking.findById(bookingId);
  if (!b || String(b.user) !== String(req.user._id)) throw fail('Booking not found', 404);
  if (b.status !== 'completed') throw fail('You can review only completed bookings');
  if (await Review.exists({ booking: b._id })) throw fail('Already reviewed');
  if (!(rating >= 1 && rating <= 5)) throw fail('Rating must be 1 to 5');
  await Review.create({ booking: b._id, user: req.user._id, worker: b.worker, rating, comment });
  const all = await Review.find({ worker: b.worker });
  await User.findByIdAndUpdate(b.worker, { ratingCount: all.length, avgRating: +(all.reduce((s, x) => s + x.rating, 0) / all.length).toFixed(1) });
  res.status(201).json({ ok: true });
}));

app.get('/api/notifications', auth(), h(async (req, res) =>
  res.json(await Notification.find({ user: req.user._id }).sort('-createdAt').limit(20))));
app.post('/api/notifications/read', auth(), h(async (req, res) => {
  await Notification.updateMany({ user: req.user._id, read: false }, { read: true });
  res.json({ ok: true });
}));

app.get('/api/health', (req, res) => {
  res.json({ ok: mongoose.connection.readyState === 1, dbState: mongoose.connection.readyState });
});

app.use((err, req, res, next) => {
  const dup = err.code === 11000;
  const status = !dup && typeof err.code === 'number' && err.code < 600 ? err.code : 400;
  res.status(status).json({ error: dup ? 'Duplicate value' : err.message });
});

const PORT = process.env.PORT || 5000;
if (require.main === module) {
  if (!process.env.MONGO_URI) {
    console.error('MongoDB connection failed: MONGO_URI is not set in environment variables.');
    process.exit(1);
  }

  mongoose.connect(process.env.MONGO_URI, { serverSelectionTimeoutMS: 30000, connectTimeoutMS: 30000, family: 4 })
    .then(async () => {
      // give older workers a district based on their area
      for (const [area, district] of [['Coimbatore', 'Coimbatore'], ['Pollachi', 'Coimbatore'], ['Chennai', 'Chennai'], ['Madurai', 'Madurai'], ['Salem', 'Salem']])
        await User.updateMany({ role: 'worker', district: null, area: new RegExp(area, 'i') }, { district });
    })
    .then(() => app.listen(PORT, () => console.log(`API on port ${PORT}, MongoDB connected`)))
    .catch((e) => {
      console.error('MongoDB connection failed:', e.message);
      if (e.name === 'MongooseServerSelectionError') {
        console.error('Hint: Check MONGO_URI and ensure your IP (or 0.0.0.0/0 for cloud hosts) is allowed in MongoDB Atlas Network Access.');
      }
      process.exit(1);
    });
}

module.exports = { app, dayBounds, safe, view, sign };
