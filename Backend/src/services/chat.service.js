const ChatMessage = require('../models/ChatMessage');
const config = require('../config');
const llm = require('./llm.service');

async function getHistory(userId) {
  const recent = await ChatMessage.find({ user: userId })
    .sort({ createdAt: -1 })
    .limit(config.chatHistoryLimit)
    .lean();
  return recent.reverse();
}

async function trimHistory(userId) {
  const keep = await ChatMessage.find({ user: userId })
    .sort({ createdAt: -1 })
    .limit(config.chatHistoryLimit)
    .select('_id')
    .lean();
  await ChatMessage.deleteMany({ user: userId, _id: { $nin: keep.map((message) => message._id) } });
}

async function chat(userId, message, onToken = () => {}) {
  await ChatMessage.create({ user: userId, role: 'user', content: message });
  const history = await getHistory(userId);
  let contextChars = 0;
  const context = [];
  for (const item of history.reverse()) {
    if (contextChars + item.content.length > config.llmMaxContextChars) continue;
    context.unshift({ role: item.role, content: item.content });
    contextChars += item.content.length;
  }
  const response = await llm.streamChat([
    { role: 'system', content: 'You are an interview preparation assistant. Keep answers concise, practical, and relevant to interview preparation.' },
    ...context
  ], onToken);
  await ChatMessage.create({ user: userId, role: 'assistant', content: response });
  await trimHistory(userId);
  return response;
}

module.exports = { chat, getHistory };
