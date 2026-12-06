const express = require('express');
const asyncHandler = require('../utils/asyncHandler');
const { requireAuth } = require('../middleware/auth');
const controller = require('../controllers/report.controller');

const router = express.Router();
router.get('/:sessionId/pdf', requireAuth, asyncHandler(controller.download));
module.exports = router;
