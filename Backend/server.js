require('dotenv').config();

const http = require('node:http');
const mongoose = require('mongoose');
const { Server } = require('socket.io');
const app = require('./src/app');
const config = require('./src/config');
const logger = require('./src/utils/logger');
const { assertNoExternalUrls } = require('./src/utils/offlineGuard');
const { checkLocalComponents } = require('./src/services/health.service');
const { attachSocketHandlers } = require('./src/socket');

async function start() {
  assertNoExternalUrls();
  try {
    await mongoose.connect(config.mongoUri, { serverSelectionTimeoutMS: 3000 });
    logger.info('MongoDB connected');
  } catch (error) {
    logger.error(`MongoDB unavailable: ${error.message}`);
  }

  const server = http.createServer(app);
  const io = new Server(server, {
    cors: { origin: config.allowedOrigin, methods: ['GET', 'POST'] },
    maxHttpBufferSize: config.maxAudioBytes
  });
  attachSocketHandlers(io);
  app.set('io', io);

  const components = await checkLocalComponents();
  for (const [name, component] of Object.entries(components)) {
    if ('status' in component) {
      if (component.status !== 'available') logger.warn(`${name}: ${component.message}`);
      continue;
    }
    for (const [childName, child] of Object.entries(component)) {
      if (child.status !== 'available') logger.warn(`${name}.${childName}: ${child.message}`);
    }
  }

  server.listen(config.port, config.bindAddress, () => {
    logger.info(`Offline interview backend listening on ${config.bindAddress}:${config.port}`);
  });

  const shutdown = async () => {
    server.close();
    io.close();
    await mongoose.disconnect();
    process.exit(0);
  };
  process.once('SIGINT', shutdown);
  process.once('SIGTERM', shutdown);
}

start().catch((error) => {
  logger.error(`Backend startup failed: ${error.stack || error.message}`);
  process.exitCode = 1;
});
