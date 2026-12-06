interface PyodideRuntime {
  setStdout(options: { batched: (line: string) => void }): void;
  setStderr(options: { batched: (line: string) => void }): void;
  setStdin(options: { stdin: () => string | null }): void;
  runPythonAsync(code: string): Promise<unknown>;
}

interface PythonRequest {
  runId: string;
  code: string;
  stdin: string;
}

interface PythonWorkerScope {
  onmessage: ((event: MessageEvent<PythonRequest>) => void) | null;
  postMessage(message: Record<string, unknown>): void;
  loadPyodide?: (options: {
    indexURL: string;
    packageBaseUrl: string;
    cdnUrl: string;
  }) => Promise<PyodideRuntime>;
  importScripts(...urls: string[]): void;
}

const scope = self as unknown as PythonWorkerScope;
let runtime: PyodideRuntime | undefined;
let initialization: Promise<PyodideRuntime> | undefined;
let executionQueue: Promise<void> = Promise.resolve();

function emit(data: Record<string, unknown>): void {
  scope.postMessage(data);
}

async function loadRuntime(): Promise<PyodideRuntime> {
  if (runtime) return runtime;
  if (!initialization) {
    initialization = (async () => {
      emit({ type: 'status', status: 'loading', pct: 5 });
      try {
        scope.importScripts('/wasm/pyodide/pyodide.js');
        if (!scope.loadPyodide) throw new Error('Pyodide loader is unavailable');
        const pyodide = await scope.loadPyodide({
          indexURL: '/wasm/pyodide/',
          packageBaseUrl: '/wasm/pyodide/',
          cdnUrl: '/wasm/pyodide/',
        });
        runtime = pyodide;
        emit({ type: 'status', status: 'ready', pct: 100 });
        return pyodide;
      } catch {
        emit({ type: 'status', status: 'missing' });
        throw new Error('The local Python runtime is unavailable');
      }
    })();
  }
  return initialization;
}

async function executeRequest(event: MessageEvent<PythonRequest>): Promise<void> {
  const { runId, code, stdin } = event.data;
  const startedAt = performance.now();
  let stdout = '';
  let stderr = '';
  const append = (current: string, value: string): string => {
    const remaining = 64 * 1024 - current.length;
    return remaining > 0 ? current + value.slice(0, remaining) : current;
  };
  try {
    const pyodide = await loadRuntime();
    pyodide.setStdout({ batched: (line) => { stdout = append(stdout, `${line}\n`); } });
    pyodide.setStderr({ batched: (line) => { stderr = append(stderr, `${line}\n`); } });
    const pendingInput = stdin.split(/\r?\n/);
    pyodide.setStdin({ stdin: () => pendingInput.shift() ?? null });
    await pyodide.runPythonAsync(code);
    emit({
      type: 'result',
      runId,
      stdout,
      stderr,
      exitCode: 0,
      timeMs: Math.round(performance.now() - startedAt),
      timedOut: false,
    });
  } catch (error) {
    stderr = append(stderr, error instanceof Error ? error.message : 'Python execution failed');
    emit({
      type: 'result',
      runId,
      stdout,
      stderr,
      exitCode: 1,
      timeMs: Math.round(performance.now() - startedAt),
      timedOut: false,
    });
  }
}

scope.onmessage = (event) => {
  executionQueue = executionQueue.then(
    () => executeRequest(event),
    () => executeRequest(event),
  );
};

void loadRuntime().catch(() => undefined);
