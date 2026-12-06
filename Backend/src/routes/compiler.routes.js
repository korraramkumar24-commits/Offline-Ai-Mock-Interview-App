const express = require('express');
const asyncHandler = require('../utils/asyncHandler');
const validate = require('../middleware/validate');
const { requireAuth } = require('../middleware/auth');
const controller = require('../controllers/compiler.controller');

const router = express.Router();
router.post('/execute', requireAuth, validate(controller.schema), asyncHandler(controller.execute));
module.exports = router;
