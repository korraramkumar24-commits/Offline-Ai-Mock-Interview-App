import { AppError, type BackendApi } from '../contracts';
import { createMockBackend } from './mock/mockBackend';
import { createRealBackend } from './realBackend';

export function createBackend(options: { useMock?: boolean } = {}): BackendApi {
  if (options.useMock !== false) return createMockBackend();
  try {
    return createRealBackend();
  } catch {
    throw new AppError('INTERNAL', 'Backend services could not be initialized');
  }
}
