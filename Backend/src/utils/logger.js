const fs = require('node:fs');
const path = require('node:path');
const winston = require('winston');
const config = require('../config');

fs.mkdirSync(config.logDir, { recursive: true });

module.exports = winston.createLogger({
  level: process.env.LOG_LEVEL || 'info',
  format: winston.format.combine(winston.format.timestamp(), winston.format.errors({ stack: true }), winston.format.json()),
  transports: [
    new winston.transports.File({ filename: path.join(config.logDir, 'backend.log') }),
    new winston.transports.Console({ format: winston.format.combine(winston.format.colorize(), winston.format.simple()) })
  ]
});
