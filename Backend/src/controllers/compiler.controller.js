const Joi = require('joi');
const { success } = require('../utils/apiResponse');
const { execute } = require('../services/compiler.service');

exports.schema = Joi.object({
  language: Joi.string().valid('javascript', 'python', 'java', 'cpp').required(),
  code: Joi.string().min(1).max(require('../config').maxCodeBytes).required(),
  stdin: Joi.string().allow('').max(100000).default(''),
  testCases: Joi.array().items(Joi.object({ stdin: Joi.string().allow('').required() })).max(20).default([])
});
exports.execute = async (req, res) => success(res, await execute(req.body));
