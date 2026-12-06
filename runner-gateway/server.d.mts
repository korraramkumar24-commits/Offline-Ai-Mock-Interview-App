import type { Express } from 'express';
import type { Server } from 'node:http';
import type { WebSocketServer } from 'ws';

export interface GatewayRunRequest {
  language: 'c' | 'cpp' | 'java';
  code: string;
  stdin: string;
  timeLimitMs: number;
}

export interface GatewayRunResult {
  stdout: string;
  stderr: string;
  exitCode: number;
  timeMs: number;
  timedOut: boolean;
}

export interface GatewayOptions {
  env?: NodeJS.ProcessEnv;
  executor?: (
    request: GatewayRunRequest,
    signal: AbortSignal,
  ) => Promise<GatewayRunResult>;
}

export function createGateway(options?: GatewayOptions): Express;
export function createGatewayServer(options?: GatewayOptions): {
  app: Express;
  server: Server;
  wss: WebSocketServer;
};
