const express = require('express');
const asyncHandler = require('../utils/asyncHandler');
const { requireAuth } = require('../middleware/auth');
const { createUpload } = require('../middleware/upload');
const controller = require('../controllers/stt.controller');

const upload = createUpload({
  maxBytes: require('../config').maxAudioBytes,
  allowedMimeTypes: ['audio/wav', 'audio/x-wav', 'audio/mpeg', 'audio/mp3', 'audio/webm', 'audio/ogg', 'audio/mp4', 'audio/x-m4a']
});
const router = express.Router();
router.post('/', requireAuth, upload.single('audio'), asyncHandler(controller.transcribe));
module.exports = router;
