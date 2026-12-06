const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const User = require('../models/User');
const config = require('../config');
const { AppError } = require('../utils/errors');

function createToken(user) {
  return jwt.sign({ sub: user.id, ver: user.tokenVersion }, config.jwtSecret, { expiresIn: config.jwtExpiresIn });
}

async function register({ name, email, password }) {
  const existing = await User.exists({ email: email.toLowerCase() });
  if (existing) throw new AppError('An account with that email already exists.', 409, 'EMAIL_IN_USE');
  const passwordHash = await bcrypt.hash(password, 12);
  const user = await User.create({ name, email, passwordHash });
  return { token: createToken(user), user: { id: user.id, name: user.name, email: user.email } };
}

async function login({ email, password }) {
  const user = await User.findOne({ email: email.toLowerCase() }).select('+passwordHash');
  if (!user || !(await bcrypt.compare(password, user.passwordHash))) {
    throw new AppError('Email or password is incorrect.', 401, 'INVALID_CREDENTIALS');
  }
  return { token: createToken(user), user: { id: user.id, name: user.name, email: user.email } };
}

async function logout(user) {
  user.tokenVersion += 1;
  await user.save();
}

module.exports = { register, login, logout };
