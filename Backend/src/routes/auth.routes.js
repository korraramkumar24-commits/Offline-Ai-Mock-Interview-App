const express = require('express');
const asyncHandler = require('../utils/asyncHandler');
const validate = require('../middleware/validate');
const controller = require('../controllers/auth.controller');
const { requireAuth } = require('../middleware/auth');

const router = express.Router();
router.post('/register', validate(controller.registerSchema), asyncHandler(controller.register));
router.post('/login', validate(controller.loginSchema), asyncHandler(controller.login));
router.post('/logout', requireAuth, asyncHandler(controller.logout));
router.get('/me', requireAuth, asyncHandler(controller.me));
module.exports = router;
