const express = require('express');
const asyncHandler = require('../utils/asyncHandler');
const validate = require('../middleware/validate');
const { requireAuth } = require('../middleware/auth');
const controller = require('../controllers/chat.controller');

const router = express.Router();
router.use(requireAuth);
router.post('/', validate(controller.schema), asyncHandler(controller.send));
router.get('/history', asyncHandler(controller.history));
module.exports = router;
