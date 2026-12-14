/** Per-file, per-body review state. No browser or DOM dependencies. */
const STATUSES = new Set(['idle', 'queued', 'running', 'success', 'error']);

function assertReviews(reviews) {
  if (!(reviews instanceof Map)) throw new TypeError('Body reviews must be a Map.');
}

function freshEntry(body) {
  return {
    ...body,
    index: body.index,
    status: 'idle',
    result: null,
    error: null,
    duration: null,
    signature: null,
    reviewedAt: null,
  };
}

/** Call again for each newly selected file; no state is shared between files. */
export function createBodyReviews(bodies = []) {
  if (!Array.isArray(bodies)) throw new TypeError('Bodies must be an array.');
  const reviews = new Map();
  for (const body of bodies) {
    if (!body || !Number.isInteger(body.index) || body.index < 0) {
      throw new TypeError('Every body requires a non-negative integer index.');
    }
    if (reviews.has(body.index)) throw new RangeError(`Duplicate body index: ${body.index}`);
    reviews.set(body.index, freshEntry(body));
  }
  return reviews;
}

/**
 * Reset only selected bodies before a sequential run. Entries retain their
 * original order; callers run their selected indices in the desired order.
 * The signature describes user conditions and must not contain bodyIndex.
 */
export function queueBodyReviews(reviews, indices, signature) {
  assertReviews(reviews);
  if (!Array.isArray(indices)) throw new TypeError('Selected indices must be an array.');
  if (typeof signature !== 'string') throw new TypeError('A conditions signature is required.');
  const selected = [...new Set(indices)];
  for (const index of selected) {
    if (!reviews.has(index)) throw new RangeError(`Unknown body index: ${index}`);
  }
  const next = new Map(reviews);
  for (const index of selected) {
    const entry = freshEntry(reviews.get(index));
    next.set(index, { ...entry, status: 'queued', signature });
  }
  return next;
}

/** Immutable single-body update; successful siblings survive a failed body. */
export function updateBodyReview(reviews, index, patch) {
  assertReviews(reviews);
  if (!reviews.has(index)) throw new RangeError(`Unknown body index: ${index}`);
  if (!patch || typeof patch !== 'object' || Array.isArray(patch)) {
    throw new TypeError('A body review patch must be an object.');
  }
  const previous = reviews.get(index);
  const entry = { ...previous, ...patch, index: previous.index };
  if (!STATUSES.has(entry.status)) throw new TypeError(`Unknown review status: ${entry.status}`);
  if (entry.status === 'success' && entry.result == null) {
    throw new TypeError('A successful review must contain its result.');
  }
  if (entry.status === 'running') {
    entry.result = null;
    entry.error = null;
    entry.reviewedAt = null;
  } else if (entry.status === 'error') {
    entry.result = null;
    entry.reviewedAt = patch.reviewedAt || new Date().toISOString();
  } else if (entry.status === 'success') {
    entry.error = null;
    entry.reviewedAt = patch.reviewedAt || previous.reviewedAt || new Date().toISOString();
  }
  const next = new Map(reviews);
  next.set(index, entry);
  return next;
}

/** Only a completed result for exactly these conditions is current. */
export function isBodyReviewCurrent(entry, signature) {
  return Boolean(entry && entry.status === 'success' && entry.result != null
    && typeof signature === 'string' && entry.signature === signature);
}

export function summarizeBodyReviews(reviews) {
  assertReviews(reviews);
  const summary = { idle: 0, queued: 0, running: 0, success: 0, error: 0, total: reviews.size };
  for (const entry of reviews.values()) {
    if (!STATUSES.has(entry.status)) throw new TypeError(`Unknown review status: ${entry.status}`);
    summary[entry.status] += 1;
  }
  return summary;
}
