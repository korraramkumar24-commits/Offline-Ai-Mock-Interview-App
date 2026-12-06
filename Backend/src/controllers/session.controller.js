const Joi = require('joi');
const { success } = require('../utils/apiResponse');
const sessionService = require('../services/session.service');

exports.startSchema = Joi.object({
  role: Joi.string().trim().min(2).max(120).required(),
  level: Joi.string().trim().min(2).max(80).required(),
  type: Joi.string().valid('technical', 'hr', 'mixed').required(),
  count: Joi.number().integer().min(1).max(require('../config').maxQuestions).required(),
  resumeId: Joi.string().hex().length(24).optional()
});
exports.answerSchema = Joi.object({
  questionId: Joi.string().hex().length(24).required(),
  text: Joi.string().trim().min(1).max(20000).required()
});

exports.start = async (req, res) => {
  const result = await sessionService.startSession(req.user.id, req.body);
  const io = req.app.get('io');
  if (io) io.to(`user:${req.user.id}`).emit('session:question', { sessionId: result.session.id, question: result.question });
  return success(res, { session: result.session, question: result.question }, 201);
};
exports.next = async (req, res) => success(res, { question: await sessionService.nextQuestion(req.user.id, req.params.sessionId) });
exports.answer = async (req, res) => {
  const io = req.app.get('io');
  const result = await sessionService.answerQuestion(
    req.user.id,
    req.params.sessionId,
    req.body.questionId,
    req.body.text,
    (progress) => io && io.to(`user:${req.user.id}`).emit('session:evaluation-progress', { sessionId: req.params.sessionId, ...progress })
  );
  if (io) io.to(`user:${req.user.id}`).emit('session:evaluation-complete', {
    sessionId: result.session.id,
    evaluation: result.evaluation,
    isComplete: result.isComplete
  });
  return success(res, { evaluation: result.evaluation, isComplete: result.isComplete, answered: result.session.answers.length });
};
exports.end = async (req, res) => success(res, { session: await sessionService.endSession(req.user.id, req.params.sessionId) });
