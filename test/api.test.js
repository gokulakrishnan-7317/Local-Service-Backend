const { describe, it, before, after, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const mongoose = require('mongoose');

process.env.JWT_SECRET = process.env.JWT_SECRET || 'test-jwt-secret';

const { app, dayBounds, safe, view, sign } = require('../server');
const { User, Category, Booking, Review } = require('../models');

let server;
let baseUrl;

const request = async (path, options = {}) => {
  const res = await fetch(`${baseUrl}${path}`, {
    ...options,
    headers: {
      'Content-Type': 'application/json',
      ...(options.headers || {}),
    },
  });
  const data = await res.json().catch(() => ({}));
  return { status: res.status, data };
};

describe('Backend unit and API tests', () => {
  const originals = {
    userFindById: User.findById,
    categoryFind: Category.find,
  };

  before(async () => {
    await new Promise((resolve) => {
      server = app.listen(0, '127.0.0.1', () => {
        const { port } = server.address();
        baseUrl = `http://127.0.0.1:${port}`;
        resolve();
      });
    });
  });

  afterEach(() => {
    User.findById = originals.userFindById;
    Category.find = originals.categoryFind;
  });

  after(async () => {
    if (server) await new Promise((resolve) => server.close(resolve));
  });

  it('GET /api/health returns service status without requiring active DB connection', async () => {
    const { status, data } = await request('/api/health');
    assert.equal(status, 200);
    assert.equal(typeof data.ok, 'boolean');
    assert.equal(typeof data.dbState, 'number');
  });

  it('dayBounds parses valid YYYY-MM-DD dates in UTC and rejects invalid input', () => {
    const bounds = dayBounds('2026-12-10');
    assert.ok(bounds);
    assert.equal(bounds.start.toISOString(), '2026-12-10T00:00:00.000Z');
    assert.equal(bounds.end.toISOString(), '2026-12-10T23:59:59.999Z');
    assert.equal(dayBounds('invalid-date'), null);
    assert.equal(dayBounds(''), null);
  });

  it('safe strips password and internal fields from user objects', () => {
    const out = safe({
      _id: 'u1',
      name: 'Arun',
      email: 'arun@example.com',
      phone: '9876543210',
      role: 'worker',
      district: 'Coimbatore',
      password: 'hashed-password',
    });
    assert.deepEqual(out, {
      id: 'u1',
      name: 'Arun',
      email: 'arun@example.com',
      phone: '9876543210',
      role: 'worker',
      district: 'Coimbatore',
    });
    assert.equal('password' in out, false);
  });

  it('view hides contact details and OTP based on booking status and viewer role', () => {
    const makeDoc = (status) => ({
      toObject: () => ({
        _id: 'b1',
        status,
        otp: '4321',
        otpTries: 2,
        user: { _id: 'u1', name: 'Customer', email: 'c@example.com', phone: '9000000001' },
        worker: { _id: 'w1', name: 'Worker', email: 'w@example.com', phone: '9000000002' },
      }),
    });

    const pendingUserView = view(makeDoc('pending'), 'user');
    assert.deepEqual(pendingUserView.worker, { _id: 'w1', name: 'Worker' });
    assert.equal('otp' in pendingUserView, false);
    assert.equal('otpTries' in pendingUserView, false);

    const acceptedUserView = view(makeDoc('accepted'), 'user');
    assert.equal(acceptedUserView.worker.phone, '9000000002');
    assert.equal(acceptedUserView.otp, '4321');

    const acceptedWorkerView = view(makeDoc('accepted'), 'worker');
    assert.equal(acceptedWorkerView.user.phone, '9000000001');
    assert.equal('otp' in acceptedWorkerView, false);
    assert.equal('otpTries' in acceptedWorkerView, false);
  });

  it('POST /api/auth/register validates email, phone, and password length', async () => {
    const badEmail = await request('/api/auth/register', {
      method: 'POST',
      body: JSON.stringify({ name: 'Test', email: 'not-an-email', phone: '9876543210', password: 'password1' }),
    });
    assert.equal(badEmail.status, 400);
    assert.equal(badEmail.data.error, 'Enter a name and a valid email');

    const badPhone = await request('/api/auth/register', {
      method: 'POST',
      body: JSON.stringify({ name: 'Test', email: 'test@example.com', phone: '123', password: 'password1' }),
    });
    assert.equal(badPhone.status, 400);
    assert.equal(badPhone.data.error, 'Enter a valid mobile number');

    const shortPwd = await request('/api/auth/register', {
      method: 'POST',
      body: JSON.stringify({ name: 'Test', email: 'test@example.com', phone: '9876543210', password: '123' }),
    });
    assert.equal(shortPwd.status, 400);
    assert.equal(shortPwd.data.error, 'Password must be at least 6 characters');
  });

  it('auth middleware rejects missing tokens and enforces role checks', async () => {
    const unauth = await request('/api/auth/me');
    assert.equal(unauth.status, 401);
    assert.equal(unauth.data.error, 'Please log in');

    const fakeUser = {
      _id: new mongoose.Types.ObjectId().toString(),
      name: 'Customer',
      email: 'cust@example.com',
      phone: '9876543210',
      role: 'user',
      active: true,
    };
    User.findById = async (id) => (id === fakeUser._id ? fakeUser : null);
    const token = sign(fakeUser);

    const me = await request('/api/auth/me', {
      headers: { Authorization: `Bearer ${token}` },
    });
    assert.equal(me.status, 200);
    assert.equal(me.data.email, 'cust@example.com');

    const forbidden = await request('/api/admin/overview', {
      headers: { Authorization: `Bearer ${token}` },
    });
    assert.equal(forbidden.status, 403);
    assert.equal(forbidden.data.error, 'Not allowed');
  });

  it('GET /api/categories returns sorted category list', async () => {
    const list = [{ _id: '1', name: 'AC Repair' }, { _id: '2', name: 'Plumber' }];
    Category.find = () => ({ sort: async () => list });

    const { status, data } = await request('/api/categories');
    assert.equal(status, 200);
    assert.deepEqual(data, list);
  });

  it('GET /api/workers/:id/availability returns empty arrays when date is missing/invalid', async () => {
    const { status, data } = await request('/api/workers/w1/availability');
    assert.equal(status, 200);
    assert.deepEqual(data, { bookedSlots: [], pendingSlots: [] });
  });

  it('Mongoose models validate enum and numeric constraints', () => {
    const invalidUser = new User({ name: 'A', email: 'a@b.com', password: 'secret', role: 'superadmin' });
    assert.ok(invalidUser.validateSync().errors.role);

    const invalidBooking = new Booking({ status: 'unknown_status' });
    assert.ok(invalidBooking.validateSync().errors.status);

    const invalidReview = new Review({ rating: 6 });
    assert.ok(invalidReview.validateSync().errors.rating);

    const validReview = new Review({ rating: 5, comment: 'Great work' });
    assert.equal(validReview.validateSync(), undefined);
  });
});
