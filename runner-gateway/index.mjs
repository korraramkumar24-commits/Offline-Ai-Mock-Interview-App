import { createGatewayServer } from './server.mjs';

const { server } = createGatewayServer();
const port = Number(process.env.PORT ?? 8787);
const host = process.env.HOST ?? 'localhost';
server.listen(port, host, () => {
  console.log(`TalkReady local backend listening on http://${host}:${port}`);
});
