const express = require('express');
const asyncHandler = require('../utils/asyncHandler');
const { requireAuth } = require('../middleware/auth');
const { createUpload } = require('../middleware/upload');
const controller = require('../controllers/resume.controller');

const upload = createUpload({
  allowedMimeTypes: [
    'application/pdf',
    'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
  ]
});
const router = express.Router();
router.post('/', requireAuth, upload.single('resume'), asyncHandler(controller.analyze));
module.exports = router;
