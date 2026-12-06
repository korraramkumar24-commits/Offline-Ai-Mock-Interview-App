const InterviewSession = require('../models/InterviewSession');
const { AppError } = require('../utils/errors');

async function list(userId, page, limit) {
  const [sessions, total] = await Promise.all([
    InterviewSession.find({ user: userId }).sort({ createdAt: -1 }).skip((page - 1) * limit).limit(limit)
      .select('role level type status startedAt endedAt createdAt'),
    InterviewSession.countDocuments({ user: userId })
  ]);
  return { sessions, page, limit, total, pages: Math.ceil(total / limit) };
}

async function detail(userId, sessionId) {
  const session = await InterviewSession.findOne({ _id: sessionId, user: userId });
  if (!session) throw new AppError('Interview session not found.', 404, 'SESSION_NOT_FOUND');
  return session;
}

module.exports = { list, detail };
