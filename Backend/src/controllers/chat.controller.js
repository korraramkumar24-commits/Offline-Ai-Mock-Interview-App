const Joi = require('joi');
const ChatMessage = require('../models/ChatMessage');
const chatService = require('../services/chat.service');
const { success } = require('../utils/apiResponse');

exports.schema = Joi.object({ message: Joi.string().trim().min(1).max(4000).required() });
exports.send = async (req, res) => {
  const response = await chatService.chat(req.user.id, req.body.message);
  return success(res, { response });
};
exports.history = async (req, res) => {
  const messages = await ChatMessage.find({ user: req.user.id }).sort({ createdAt: 1 }).limit(12).lean();
  return success(res, { messages });
};
