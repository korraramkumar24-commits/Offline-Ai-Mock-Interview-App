const express = require('express');
const asyncHandler = require('../utils/asyncHandler');
const validate = require('../middleware/validate');
const { requireAuth } = require('../middleware/auth');
const controller = require('../controllers/history.controller');

const router = express.Router();
router.use(requireAuth);
router.get('/', validate(controller.querySchema, 'query'), asyncHandler(controller.list));
router.get('/:sessionId', asyncHandler(controller.detail));
module.exports = router;
