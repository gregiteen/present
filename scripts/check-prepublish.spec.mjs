import { describe, expect, it } from 'vitest';
import { hasFreshPassedCodeQuality } from './check-prepublish.mjs';

const VALID_REPORT = {
  status: 'passed',
  blockingFindings: 0,
  staleFiles: [],
  checks: ['memory-package', 'dist-freshness', 'ssss-registry', 'scaffold-brain-state'],
  head: 'a39213e31234567890abcdef1234567890abcdef',
};

describe('hasFreshPassedCodeQuality', () => {
  it('returns true for a clean non-stale report matching HEAD', () => {
    const ok = hasFreshPassedCodeQuality('/repo', {
      exists: () => true,
      readFile: () => JSON.stringify(VALID_REPORT),
      getHead: () => VALID_REPORT.head,
      env: {},
    });
    expect(ok).toBe(true);
  });

  it('returns false when TR_PREPUBLISH_FORCE_ALL=1', () => {
    const ok = hasFreshPassedCodeQuality('/repo', {
      exists: () => true,
      readFile: () => JSON.stringify(VALID_REPORT),
      getHead: () => VALID_REPORT.head,
      env: { TR_PREPUBLISH_FORCE_ALL: '1' },
    });
    expect(ok).toBe(false);
  });

  it('returns false when report is failed, stale, missing a check, or mismatched HEAD', () => {
    const cases = [
      { ...VALID_REPORT, status: 'failed' },
      { ...VALID_REPORT, blockingFindings: 1 },
      { ...VALID_REPORT, staleFiles: ['src/index.mjs'] },
      { ...VALID_REPORT, checks: ['memory-package'] },
      { ...VALID_REPORT, head: 'deadbeef00000000' },
    ];
    for (const report of cases) {
      const ok = hasFreshPassedCodeQuality('/repo', {
        exists: () => true,
        readFile: () => JSON.stringify(report),
        getHead: () => VALID_REPORT.head,
        env: {},
      });
      expect(ok).toBe(false);
    }
  });
});
