const express = require('express');
const asyncHandler = require('../utils/asyncHandler');
const validate = require('../middleware/validate');
const controller = require('../controllers/session.controller');
const { requireAuth } = require('../middleware/auth');

const router = express.Router();
router.use(requireAuth);
router.post('/', validate(controller.startSchema), asyncHandler(controller.start));
router.get('/:sessionId/next', asyncHandler(controller.next));
router.post('/:sessionId/answers', validate(controller.answerSchema), asyncHandler(controller.answer));
router.post('/:sessionId/end', asyncHandler(controller.end));
module.exports = router;
