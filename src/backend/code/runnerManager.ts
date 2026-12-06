import { AppError, type SettingsApi } from '../../contracts';
import type { EventBus } from '../../contracts/events';
import { extendRunnerCsp } from '../core/connectivity';
import { JsRunner } from './jsRunner';
import { PythonRunner } from './PythonRunner';
import { RemoteRunner } from './remoteRunner';
import { SqlRunner } from './SqlRunner';

export type RunnerKind = 'js' | 'py' | 'sql' | 'remote';

export class RunnerManager {
  readonly js = new JsRunner();
  readonly python: PythonRunner;
  readonly sql = new SqlRunner();
  readonly remote = new RemoteRunner();

  private readonly settings: SettingsApi;
  private readonly removeConnectivityListener: () => void;
  private runnerReachable = false;

  constructor(settings: SettingsApi, events: EventBus) {
    this.settings = settings;
    this.python = new PythonRunner((status) => {
      events.emit('MODEL_STATUS', {
        model: 'pyodide',
        status: status === 'missing' ? 'missing' : status,
      });
    });
    this.removeConnectivityListener = events.on('CONNECTIVITY', ({ runnerReachable }) => {
      this.runnerReachable = runnerReachable;
    });
  }

  async chooseRunner(language: string): Promise<RunnerKind> {
    const normalized = normalizeLanguage(language);
    if (normalized === 'javascript') return 'js';
    if (normalized === 'python') return 'py';
    if (normalized === 'sql') return 'sql';
    const url = (await this.settings.get()).runnerUrl;
    if (!url?.trim()) {
      throw new AppError('RUNNER_UNAVAILABLE', `${normalized} needs a configured Runner Gateway`);
    }
    extendRunnerCsp(url);
    if (!this.runnerReachable && !await this.remote.reachable(url)) {
      throw new AppError('RUNNER_UNAVAILABLE', 'The configured Runner Gateway is not reachable');
    }
    return 'remote';
  }

  async languages(): Promise<{ id: string; label: string; mode: 'offline' | 'remote' | 'unavailable' }[]> {
    const settings = await this.settings.get();
    let remoteMode: 'remote' | 'unavailable' = 'unavailable';
    if (settings.runnerUrl?.trim()) {
      extendRunnerCsp(settings.runnerUrl);
      remoteMode = await this.remote.reachable(settings.runnerUrl) ? 'remote' : 'unavailable';
      this.runnerReachable = remoteMode === 'remote';
    }
    return [
      { id: 'javascript', label: 'JavaScript', mode: 'offline' },
      { id: 'python', label: 'Python', mode: 'offline' },
      { id: 'sql', label: 'SQL', mode: 'offline' },
      { id: 'c', label: 'C', mode: remoteMode },
      { id: 'cpp', label: 'C++', mode: remoteMode },
      { id: 'java', label: 'Java', mode: remoteMode },
    ];
  }

  killAll(): void {
    this.js.killAll();
    this.python.killAll();
    this.sql.killAll();
    this.remote.killAll();
  }

  dispose(): void {
    this.killAll();
    this.removeConnectivityListener();
  }

}

export function normalizeLanguage(language: string): 'javascript' | 'python' | 'sql' | 'c' | 'cpp' | 'java' {
  const normalized = language.trim().toLocaleLowerCase();
  if (['javascript', 'js'].includes(normalized)) return 'javascript';
  if (['python', 'py'].includes(normalized)) return 'python';
  if (normalized === 'sql') return 'sql';
  if (normalized === 'c') return 'c';
  if (['cpp', 'c++'].includes(normalized)) return 'cpp';
  if (normalized === 'java') return 'java';
  throw new AppError('VALIDATION', 'This programming language is not supported');
}
