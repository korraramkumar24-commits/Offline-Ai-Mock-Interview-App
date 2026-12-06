interface BenchmarkRequest {
  type: 'benchmark';
}

interface BenchmarkResponse {
  type: 'benchmark-result';
  operationsPerSecond: number;
}

self.onmessage = (event: MessageEvent<BenchmarkRequest>) => {
  if (event.data.type !== 'benchmark') return;
  const size = 48;
  const left = new Float32Array(size * size);
  const right = new Float32Array(size * size);
  const result = new Float32Array(size * size);
  for (let index = 0; index < left.length; index += 1) {
    left[index] = (index % 17) / 17;
    right[index] = (index % 19) / 19;
  }

  const start = performance.now();
  const end = start + 10_000;
  let operations = 0;
  while (performance.now() < end) {
    for (let row = 0; row < size; row += 1) {
      for (let column = 0; column < size; column += 1) {
        let sum = 0;
        for (let inner = 0; inner < size; inner += 1) {
          sum += left[row * size + inner] * right[inner * size + column];
        }
        result[row * size + column] = sum;
      }
    }
    operations += 2 * size * size * size;
  }

  self.postMessage({
    type: 'benchmark-result',
    operationsPerSecond: operations / ((performance.now() - start) / 1000),
  } satisfies BenchmarkResponse);
};
