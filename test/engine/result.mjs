// The Java harness reports one summary only after all of its cases have run.
// Maven's exit status alone cannot prove that the engine finished.
export function engineFailure({ status, signal, error, stdout = '' }, expected) {
  if (error) return `Maven failed: ${error.message}`;
  if (signal) return `Maven stopped by ${signal}`;
  if (status !== 0) return `Maven exited with status ${status}`;
  if (expected === 0) return 'no cases to evaluate';

  const summaries = [...stdout.matchAll(/^done (\d+) cases, (\d+) failure\(s\)$/gm)];
  if (summaries.length === 0) return 'the harness did not finish';
  if (summaries.length > 1) return 'the harness reported multiple summaries';
  const [, cases, failures] = summaries[0];
  if (Number(cases) !== expected) return `expected ${expected} cases, evaluated ${cases}`;
  if (Number(failures) !== 0) return `${failures} failure(s)`;
  if (/^FAIL\b/m.test(stdout)) return 'the harness reported a failure before its success summary';
  return null;
}
