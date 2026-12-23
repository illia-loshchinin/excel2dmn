import { describe, it, expect } from 'vitest';
import { engineFailure } from './result.mjs';

describe('engine completion check', () => {
  const ok = 'done 36 cases, 0 failure(s)';

  it('accepts one complete result with LF or CRLF line endings', () => {
    for (const eol of ['\n', '\r\n']) {
      const stdout = ['parsed example.dmn', ok, ''].join(eol);
      expect(engineFailure({ status: 0, stdout }, 36)).toBeNull();
    }
  });

  it.each([
    ['a Java crash masked by Maven', 'parsed example.dmn\n', /did not finish/],
    ['a truncated summary', 'done 36 cases, 0 fail', /did not finish/],
    ['missing evaluations', 'done 35 cases, 0 failure(s)', /expected 36 cases, evaluated 35/],
    ['failed evaluations', 'done 36 cases, 2 failure(s)', /2 failure/],
    ['duplicate summaries', `${ok}\n${ok}`, /multiple summaries/],
    ['contradictory output', `FAIL parse example.dmn\n${ok}`, /failure before/],
  ])('rejects %s even with exit code zero', (_reason, stdout, message) => {
    expect(engineFailure({ status: 0, stdout }, 36)).toMatch(message);
  });

  it('rejects an empty manifest', () => {
    expect(engineFailure({ status: 0, stdout: 'done 0 cases, 0 failure(s)' }, 0)).toMatch(
      /no cases/,
    );
  });

  it('rejects process failures even with an otherwise valid summary', () => {
    expect(engineFailure({ status: 1, stdout: ok }, 36)).toMatch(/status 1/);
    expect(engineFailure({ status: null, signal: 'SIGTERM', stdout: ok }, 36)).toMatch(/SIGTERM/);
    expect(engineFailure({ status: null, error: new Error('spawn mvn ENOENT') }, 36)).toMatch(
      /ENOENT/,
    );
  });
});
