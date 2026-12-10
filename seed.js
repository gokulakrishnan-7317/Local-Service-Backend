require('dotenv').config();
const mongoose = require('mongoose');
const bcrypt = require('bcryptjs');
  const { User, Category, Booking } = require('./models');

(async () => {
  if (!process.env.MONGO_URI) {
    console.error('MongoDB connection failed: MONGO_URI is not set.');
    process.exit(1);
  }
  await mongoose.connect(process.env.MONGO_URI, { serverSelectionTimeoutMS: 30000, connectTimeoutMS: 30000, family: 4 });
  // remove legacy collection/invalid data without deleting admin@local.com
  await mongoose.connection.collection('services').drop().catch(() => {});
  await Booking.deleteMany({ worker: { $exists: false } });
  await User.deleteMany({ role: { $nin: ['user', 'worker', 'admin'] } });

  const names = ['Electrician', 'Plumber', 'Carpenter', 'Painter', 'AC Repair', 'Cleaning', 'Appliance Repair', 'Pest Control'];
  for (const name of names) await Category.updateOne({ name }, { name }, { upsert: true });

  const adminPass = await bcrypt.hash('admin123', 10);
  await User.updateOne(
    { email: 'admin@local.com' },
    { name: 'Admin', email: 'admin@local.com', phone: '9000000000', role: 'admin', active: true, password: adminPass },
    { upsert: true }
  );
  await User.updateOne(
    { email: 'admin@gmail.com' },
    { name: 'Admin', email: 'admin@gmail.com', phone: '9000000000', role: 'admin', active: true, password: adminPass },
    { upsert: true }
  );

  const demo = [
    ['Arun Kumar', 'arun@gmail.com', '9876500001', 'Plumber', 'Coimbatore', 'RS Puram', 6, 400, 'Leak fixing, concealed piping, bathroom fittings and motor installation.'],
    ['Ravi Shankar', 'ravi@gmail.com', '9876500002', 'Electrician', 'Coimbatore', 'Pollachi', 8, 500, 'Complete house wiring, MCB boards, inverter setup, fans and lighting.'],
    ['Meena Devi', 'meena@gmail.com', '9876500003', 'Painter', 'Coimbatore', 'Gandhipuram', 5, 900, 'Interior emulsion, waterproofing, texture walls and exterior repainting.'],
    ['Karthik R', 'karthik@gmail.com', '9876500004', 'Cleaning', 'Coimbatore', 'Peelamedu', 3, 1200, 'Full home deep cleaning, kitchen degreasing and bathroom sanitization.'],
    ['Suresh M', 'suresh@gmail.com', '9876500005', 'AC Repair', 'Chennai', 'Anna Nagar', 7, 600, 'Split & window AC jet servicing, gas refilling, PCB and compressor repair.'],
    ['Lakshmi P', 'lakshmi@gmail.com', '9876500006', 'Cleaning', 'Madurai', 'KK Nagar', 4, 800, 'Home, sofa, kitchen and post-renovation deep cleaning specialist.'],
    ['Prakash S', 'prakash@gmail.com', '9876500007', 'Carpenter', 'Salem', 'Fairlands', 9, 550, 'Modular wardrobe repair, door hinges, locks and custom woodwork.'],
    ['Vignesh K', 'vignesh@gmail.com', '9876500008', 'Electrician', 'Chennai', 'Adyar', 6, 450, 'Smart switches, EV charger points, earthing checks and fault finding.'],
    ['Deepak N', 'deepak@gmail.com', '9876500009', 'Appliance Repair', 'Tiruchirappalli', 'Thillai Nagar', 7, 500, 'Washing machine, refrigerator, microwave and RO purifier service.'],
    ['Senthil V', 'senthil@gmail.com', '9876500010', 'Plumber', 'Tiruppur', 'Avinashi Road', 5, 380, 'Tap replacement, overhead tank cleaning, drainage block clearing.'],
    ['Anitha B', 'anitha@gmail.com', '9876500011', 'Pest Control', 'Chennai', 'Velachery', 6, 950, 'Odourless cockroach, termite and mosquito control with herbal gel.'],
  ];
  const meta = mongoose.connection.collection('meta'); // demo workers are added once, so deleted ones stay deleted
  for (const [name, email, phone, cat, district, area, experience, price, description] of demo) {
    if (await meta.findOne({ key: 'demo' })) break;
    if (await User.exists({ email })) continue;
    const c = await Category.findOne({ name: cat });
    await User.create({ name, email, phone, role: 'worker', category: c._id, district, area, experience, price, description, password: await bcrypt.hash('worker123', 10) });
  }
  await meta.updateOne({ key: 'demo' }, { $set: { key: 'demo' } }, { upsert: true });
  console.log('Seeded.\nAdmin:  admin@local.com / admin123 (also admin@gmail.com / admin123)\nWorkers: arun@gmail.com, ravi@gmail.com, suresh@gmail.com, etc. / worker123');
  process.exit(0);
})();
