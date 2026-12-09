require('dotenv').config();
const mongoose = require('mongoose');
const bcrypt = require('bcryptjs');
const { User, Category, Booking } = require('./models');

(async () => {
  await mongoose.connect(process.env.MONGO_URI);
  // remove data from older versions of this project
  await mongoose.connection.collection('services').drop().catch(() => {});
  await Booking.deleteMany({ worker: { $exists: false } });
  await User.deleteMany({ email: { $in: ['admin@local.com'] } });
  await User.deleteMany({ role: { $nin: ['user', 'worker', 'admin'] } });

  const names = ['Electrician', 'Plumber', 'Carpenter', 'Painter', 'AC Repair', 'Cleaning', 'Appliance Repair'];
  for (const name of names) await Category.updateOne({ name }, { name }, { upsert: true });
  await User.updateOne({ email: 'admin@gmail.com' },
    { name: 'Admin', email: 'admin@gmail.com', phone: '9000000000', role: 'admin', active: true, password: await bcrypt.hash('admin123', 10) }, { upsert: true });

  const demo = [
    ['Arun Kumar', 'arun@gmail.com', '9876500001', 'Plumber', 'Coimbatore', 6, 400, 'Leak fixing, pipe and bathroom fittings.'],
    ['Ravi Shankar', 'ravi@gmail.com', '9876500002', 'Electrician', 'Pollachi', 8, 500, 'Wiring, switches, fans and lights.'],
    ['Meena Devi', 'meena@gmail.com', '9876500003', 'Painter', 'Coimbatore', 5, 900, 'Interior and exterior wall painting.'],
    ['Karthik R', 'karthik@gmail.com', '9876500004', 'Cleaning', 'Pollachi', 3, 1200, 'Full home deep cleaning.'],
  ];
  const meta = mongoose.connection.collection('meta'); // demo workers are added once, so deleted ones stay deleted
  demo.push(['Suresh M', 'suresh@gmail.com', '9876500005', 'AC Repair', 'Chennai', 7, 600, 'AC service and gas filling.'],
    ['Lakshmi P', 'lakshmi@gmail.com', '9876500006', 'Cleaning', 'Madurai', 4, 800, 'Home and kitchen cleaning.'],
    ['Prakash S', 'prakash@gmail.com', '9876500007', 'Carpenter', 'Salem', 9, 550, 'Doors, cupboards and furniture repair.']);
  for (const [name, email, phone, cat, area, experience, price, description] of demo) {
    if (await meta.findOne({ key: 'demo' })) break;
    if (await User.exists({ email })) continue;
    const c = await Category.findOne({ name: cat });
    await User.create({ name, email, phone, role: 'worker', category: c._id, district: area === 'Pollachi' ? 'Coimbatore' : area, area, experience, price, description, password: await bcrypt.hash('worker123', 10) });
  }
  await meta.updateOne({ key: 'demo' }, { $set: { key: 'demo' } }, { upsert: true });
  console.log('Seeded.\nAdmin:  admin@gmail.com / admin123\nWorkers: arun@gmail.com, ravi@gmail.com, meena@gmail.com, karthik@gmail.com / worker123');
  process.exit(0);
})();
