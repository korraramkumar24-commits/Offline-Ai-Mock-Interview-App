const Joi = require('joi');
const { success } = require('../utils/apiResponse');
const historyService = require('../services/history.service');

exports.querySchema = Joi.object({
  page: Joi.number().integer().min(1).default(1),
  limit: Joi.number().integer().min(1).max(50).default(20)
});
exports.list = async (req, res) => success(res, await historyService.list(req.user.id, req.validatedQuery.page, req.validatedQuery.limit));
exports.detail = async (req, res) => success(res, { session: await historyService.detail(req.user.id, req.params.sessionId) });
