const express = require('express');
const asyncHandler = require('../utils/asyncHandler');
const validate = require('../middleware/validate');
const { requireAuth } = require('../middleware/auth');
const controller = require('../controllers/tts.controller');

const router = express.Router();
router.post('/', requireAuth, validate(controller.schema), asyncHandler(controller.synthesize));
router.post('/info', requireAuth, validate(controller.schema), asyncHandler(controller.synthesizeInfo));
module.exports = router;
