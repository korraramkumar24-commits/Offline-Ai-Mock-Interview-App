const jwt = require('jsonwebtoken');
const User = require('../models/User');
const config = require('../config');
const { AppError } = require('../utils/errors');

async function authenticateToken(token) {
  const payload = jwt.verify(token, config.jwtSecret);
  const user = await User.findById(payload.sub);
  if (!user || user.tokenVersion !== payload.ver) throw new AppError('Authentication required.', 401, 'UNAUTHORIZED');
  return user;
}

async function requireAuth(req, res, next) {
  try {
    const header = req.get('authorization') || '';
    const token = header.startsWith('Bearer ') ? header.slice(7) : '';
    if (!token) throw new AppError('Authentication required.', 401, 'UNAUTHORIZED');
    req.user = await authenticateToken(token);
    next();
  } catch (error) {
    if (error instanceof AppError) return next(error);
    next(new AppError('Invalid or expired access token.', 401, 'UNAUTHORIZED'));
  }
}

module.exports = { requireAuth, authenticateToken };
