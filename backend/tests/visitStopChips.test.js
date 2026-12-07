import test from 'node:test';
import assert from 'node:assert/strict';

// Mirror frontend completed-stop chip rules (src/utils/visitStopChips.js) for CI
// without pulling Vite theme into Node.

function completedStopOutcomeChip({ status, visitOutcome, earlySettlement } = {}) {
  if (String(status || '').toLowerCase() !== 'completed') return null;
  const lower = String(visitOutcome || '').trim().toLowerCase();
  if (lower.includes('refus')) return 'Refused';
  if (lower.includes('unavailable') || lower.includes('not available')) return 'Not available';
  if (lower.includes('promise')) return 'Promise to Pay';
  if (lower.includes('partial')) return 'Partial';
  if (
    earlySettlement
    || lower === 'early settlement'
    || lower.includes('early')
    || lower === 'settled in full'
  ) {
    return 'Settled (early discount)';
  }
  if (lower === 'collected' || lower === 'paid' || !lower) return 'Collected';
  if (lower === 'no payment' || lower === 'rescheduled' || lower === 'other') {
    return visitOutcome || 'Not available';
  }
  return visitOutcome || 'Collected';
}

function displayVisitReasonChips(row) {
  if (String(row.status || '').toLowerCase() === 'completed') {
    const chip = completedStopOutcomeChip(row);
    return chip ? [chip] : [];
  }
  return Array.isArray(row.visitReasons) ? row.visitReasons : [];
}

function publishedAsLabel(row) {
  const reasons = Array.isArray(row.visitReasons) ? row.visitReasons.filter(Boolean) : [];
  if (!reasons.length) return null;
  return `Published as: ${reasons.join(', ')}`;
}

test('completed early settlement chip replaces Overdue', () => {
  const chips = displayVisitReasonChips({
    status: 'Completed',
    visitOutcome: 'Early Settlement',
    visitReasons: ['Overdue'],
  });
  assert.deepEqual(chips, ['Settled (early discount)']);
  assert.ok(!chips.includes('Overdue'));
  assert.ok(!chips.includes('Due'));
});

test('completed collected chip', () => {
  assert.deepEqual(
    displayVisitReasonChips({
      status: 'Completed',
      visitOutcome: 'Collected',
      visitReasons: ['Overdue', 'Due'],
    }),
    ['Collected']
  );
});

test('pending keeps schedule reasons', () => {
  assert.deepEqual(
    displayVisitReasonChips({
      status: 'Pending',
      visitReasons: ['Overdue'],
    }),
    ['Overdue']
  );
});

test('published as label keeps original reasons for detail panel', () => {
  assert.equal(
    publishedAsLabel({ visitReasons: ['Overdue'] }),
    'Published as: Overdue'
  );
});

test('refused and not available chips', () => {
  assert.equal(
    completedStopOutcomeChip({ status: 'Completed', visitOutcome: 'Customer Refused' }),
    'Refused'
  );
  assert.equal(
    completedStopOutcomeChip({ status: 'Completed', visitOutcome: 'Customer Not Available' }),
    'Not available'
  );
});
