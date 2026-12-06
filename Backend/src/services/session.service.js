const InterviewSession = require('../models/InterviewSession');
const ResumeAnalysis = require('../models/ResumeAnalysis');
const { generateQuestions } = require('./question.service');
const { evaluateAnswer } = require('./evaluation.service');
const { AppError } = require('../utils/errors');
const mongoose = require('mongoose');

async function startSession(userId, input) {
  let skills = [];
  if (input.resumeId) {
    const resume = await ResumeAnalysis.findOne({ _id: input.resumeId, user: userId }).select('+extractedText');
    if (!resume) throw new AppError('Resume analysis was not found.', 404, 'RESUME_NOT_FOUND');
    skills = resume.skills;
  }
  const questions = await generateQuestions({ ...input, skills });
  const session = await InterviewSession.create({
    user: userId,
    role: input.role,
    level: input.level,
    type: input.type,
    questions: questions.map((question, order) => ({ ...question, order }))
  });
  return { session, question: session.questions[0] };
}

async function getOwnedSession(userId, sessionId) {
  if (!mongoose.Types.ObjectId.isValid(sessionId)) throw new AppError('Invalid session id.', 400, 'INVALID_ID');
  const session = await InterviewSession.findOne({ _id: sessionId, user: userId });
  if (!session) throw new AppError('Interview session not found.', 404, 'SESSION_NOT_FOUND');
  return session;
}

async function nextQuestion(userId, sessionId) {
  const session = await getOwnedSession(userId, sessionId);
  if (session.status !== 'in_progress') throw new AppError('This interview session has ended.', 409, 'SESSION_COMPLETED');
  return session.questions[session.answers.length] || null;
}

async function answerQuestion(userId, sessionId, questionId, text, onProgress) {
  if (typeof text !== 'string' || !text.trim() || text.length > 20000) {
    throw new AppError('Answer must contain 1-20000 characters.', 400, 'VALIDATION_ERROR');
  }
  const session = await getOwnedSession(userId, sessionId);
  if (session.status !== 'in_progress') throw new AppError('This interview session has ended.', 409, 'SESSION_COMPLETED');
  const question = session.questions[session.answers.length];
  if (!question || String(question._id) !== String(questionId)) throw new AppError('Answer must be submitted for the current question.', 409, 'QUESTION_OUT_OF_ORDER');
  const evaluation = await evaluateAnswer(question, text, onProgress);
  session.answers.push({ questionId: question._id, text, evaluation });
  try {
    await session.save();
  } catch (error) {
    if (error.name === 'VersionError') {
      throw new AppError('The session changed while this answer was being evaluated. Refresh the current question.', 409, 'SESSION_CHANGED');
    }
    throw error;
  }
  return { session, evaluation, isComplete: session.answers.length === session.questions.length };
}

async function endSession(userId, sessionId) {
  const session = await getOwnedSession(userId, sessionId);
  if (session.status === 'in_progress') {
    session.status = 'completed';
    session.endedAt = new Date();
    await session.save();
  }
  return session;
}

module.exports = { startSession, getOwnedSession, nextQuestion, answerQuestion, endSession };
