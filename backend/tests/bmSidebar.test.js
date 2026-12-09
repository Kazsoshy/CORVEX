import test from 'node:test';
import assert from 'node:assert/strict';
import { branchManagerRole } from '../../src/rolePages/branchManager.js';

const sections = branchManagerRole.navSections;
const links = sections.flatMap((section) => section.items);
const pathOf = (to) => to.split('?')[0];

test('BM Results lists SAW Results once', () => {
  const results = sections.find((section) => section.title === 'Results');
  assert.ok(results, 'Results group exists');
  assert.deepEqual(
    results.items.map((item) => item.label),
    ['Staff Performance', 'SAW Results', 'Reports & Analytics'],
  );
});

test('no duplicate labels or targets in the BM sidebar', () => {
  assert.equal(new Set(links.map((item) => item.label)).size, links.length);
  assert.equal(new Set(links.map((item) => pathOf(item.to))).size, links.length);
});
