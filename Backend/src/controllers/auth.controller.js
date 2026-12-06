const Joi = require('joi');
const { success } = require('../utils/apiResponse');
const authService = require('../services/auth.service');

exports.registerSchema = Joi.object({
  name: Joi.string().trim().min(2).max(80).required(),
  email: Joi.string().trim().email().max(254).required(),
  password: Joi.string().min(10).max(128).required()
});
exports.loginSchema = Joi.object({
  email: Joi.string().trim().email().max(254).required(),
  password: Joi.string().min(1).max(128).required()
});
exports.register = async (req, res) => success(res, await authService.register(req.body), 201);
exports.login = async (req, res) => success(res, await authService.login(req.body));
exports.logout = async (req, res) => {
  await authService.logout(req.user);
  return success(res, { message: 'Logged out.' });
};
exports.me = async (req, res) => success(res, { id: req.user.id, name: req.user.name, email: req.user.email });
