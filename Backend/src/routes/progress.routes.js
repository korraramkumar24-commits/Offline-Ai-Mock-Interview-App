const express = require('express');
const asyncHandler = require('../utils/asyncHandler');
const { requireAuth } = require('../middleware/auth');
const controller = require('../controllers/progress.controller');

const router = express.Router();
router.get('/', requireAuth, asyncHandler(controller.get));
module.exports = router;
