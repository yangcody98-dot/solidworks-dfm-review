import test from 'node:test';
import assert from 'node:assert/strict';
import {
  createBodyReviews, queueBodyReviews, updateBodyReview,
  isBodyReviewCurrent, summarizeBodyReviews,
} from '../web/body-review.js';

const bodies = [
  { index: 0, name: '实体 1', dimensions: [60, 40, 10], volume: 24000 },
  { index: 1, name: '实体 2', dimensions: [20, 15, 5], volume: 1500 },
];
const signature = JSON.stringify({ reviewMode: 'general', material: '6061' });
const resultA = { fileName: 'part.step', selectedBody: { index: 0, count: 2 }, issues: [] };
const resultB = { fileName: 'part.step', selectedBody: { index: 1, count: 2 }, issues: [{ id: 'wall' }] };
const reviewedAt = '2026-10-15T08:30:00.000Z';

test('two bodies retain independent results, durations and conditions', () => {
  const initial = createBodyReviews(bodies);
  let reviews = queueBodyReviews(initial, [0, 1], signature);
  reviews = updateBodyReview(reviews, 0, { status: 'running' });
  reviews = updateBodyReview(reviews, 0, { status: 'success', result: resultA, duration: 0.6, reviewedAt });
  reviews = updateBodyReview(reviews, 1, { status: 'running' });
  reviews = updateBodyReview(reviews, 1, { status: 'success', result: resultB, duration: 1.2, reviewedAt });
  assert.equal(initial.get(0).status, 'idle');
  assert.equal(reviews.get(0).result, resultA);
  assert.equal(reviews.get(1).result, resultB);
  assert.equal(reviews.get(0).duration, 0.6);
  assert.equal(reviews.get(1).duration, 1.2);
  assert.equal(reviews.get(0).reviewedAt, reviewedAt);
  assert.equal(reviews.get(1).signature, signature);
  assert.deepEqual(summarizeBodyReviews(reviews), { idle: 0, queued: 0, running: 0, success: 2, error: 0, total: 2 });
});

test('partial failure leaves an already successful sibling untouched', () => {
  let reviews = queueBodyReviews(createBodyReviews(bodies), [0, 1], signature);
  reviews = updateBodyReview(reviews, 0, { status: 'success', result: resultA, duration: 0.8 });
  const successfulSibling = reviews.get(0);
  reviews = updateBodyReview(reviews, 1, { status: 'error', error: '此实体几何无效', duration: 0.3, reviewedAt });
  assert.equal(reviews.get(0), successfulSibling);
  assert.equal(reviews.get(1).result, null);
  assert.equal(reviews.get(1).error, '此实体几何无效');
  assert.equal(reviews.get(1).reviewedAt, reviewedAt);
  assert.deepEqual(summarizeBodyReviews(reviews), { idle: 0, queued: 0, running: 0, success: 1, error: 1, total: 2 });
});

test('rerunning selected bodies clears their old result and preserves unselected results', () => {
  let reviews = queueBodyReviews(createBodyReviews(bodies), [0, 1], signature);
  reviews = updateBodyReview(reviews, 0, { status: 'success', result: resultA, duration: 1, reviewedAt });
  reviews = updateBodyReview(reviews, 1, { status: 'success', result: resultB, duration: 2, reviewedAt });
  const original = reviews, unselected = reviews.get(1);
  const changedSignature = JSON.stringify({ reviewMode: 'general', material: 'POM' });
  reviews = queueBodyReviews(reviews, [0, 0], changedSignature);
  assert.equal(reviews.get(0).status, 'queued');
  assert.equal(reviews.get(0).result, null);
  assert.equal(reviews.get(0).error, null);
  assert.equal(reviews.get(0).duration, null);
  assert.equal(reviews.get(0).reviewedAt, null);
  assert.equal(reviews.get(0).signature, changedSignature);
  assert.equal(reviews.get(1), unselected);
  assert.equal(original.get(0).result, resultA);
});

test('condition signatures identify stale results and pending entries are never current', () => {
  let reviews = queueBodyReviews(createBodyReviews(bodies), [0, 1], signature);
  reviews = updateBodyReview(reviews, 0, { status: 'success', result: resultA });
  assert.equal(isBodyReviewCurrent(reviews.get(0), signature), true);
  assert.equal(isBodyReviewCurrent(reviews.get(0), JSON.stringify({ reviewMode: 'general', material: '304' })), false);
  assert.equal(isBodyReviewCurrent(reviews.get(1), signature), false);
  assert.equal(isBodyReviewCurrent(null, signature), false);
});

test('rebuilding on file change starts clean without mutating the prior file', () => {
  let oldFile = queueBodyReviews(createBodyReviews(bodies), [0], signature);
  oldFile = updateBodyReview(oldFile, 0, { status: 'success', result: resultA });
  const newFile = createBodyReviews([{ index: 0, name: '另一文件的实体' }]);
  assert.equal(newFile.get(0).status, 'idle');
  assert.equal(newFile.get(0).result, null);
  assert.equal(newFile.get(0).signature, null);
  assert.equal(oldFile.get(0).result, resultA);
});

test('invalid indices cannot create entries or partially mutate an existing queue', () => {
  const reviews = createBodyReviews(bodies);
  assert.throws(() => queueBodyReviews(reviews, [0, 99], signature), RangeError);
  assert.throws(() => updateBodyReview(reviews, 99, { status: 'running' }), RangeError);
  assert.equal(reviews.get(0).status, 'idle');
  assert.throws(() => createBodyReviews([{ index: 0 }, { index: 0 }]), RangeError);
});
