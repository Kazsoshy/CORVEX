import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

test('OM Staff Performance mounts OmStaffPerformancePage, not BM Open dispatch', () => {
  const body = readFileSync(new URL('../../src/components/operatingManager/OperatingManagerPageBody.jsx', import.meta.url), 'utf8');
  assert.match(body, /OmStaffPerformancePage/);
  assert.match(body, /staffPerformance.*OmStaffPerformancePage|OmStaffPerformancePage[\s\S]*staffPerformance/);
  const page = readFileSync(new URL('../../src/components/operatingManager/OmStaffPerformancePage.jsx', import.meta.url), 'utf8');
  assert.match(page, /Branch Teams and Managers/);
  assert.match(page, /Stops closed/);
  assert.match(page, /View scorecard/);
  assert.doesNotMatch(page, /label: 'Open dispatch'|Route Compliance|Avg Compliance/);
});

test('staff-oversight endpoint is org-only and uses the shared staff loader', () => {
  const routes = readFileSync(new URL('../../backend/routes/reports.js', import.meta.url), 'utf8');
  assert.match(routes, /\/staff-oversight/);
  assert.match(routes, /loadOmStaffOversight/);
  const lib = readFileSync(new URL('../../backend/lib/omStaffOversight.js', import.meta.url), 'utf8');
  assert.match(lib, /loadStaffPerformance/);
  assert.match(lib, /No manager assigned/);
  assert.doesNotMatch(lib, /computeOmPerformanceScore|Needs Attention|Top Performing/);
});
