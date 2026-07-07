/**
 * Pure centroid-based spam classification math. No I/O — the worker fetches the
 * corpus and builds the centroids; this module only scores a query vector.
 *
 * v1 of the embedding classifier (spam plan Phase 4): score a message by how
 * much closer its embedding sits to the org's SPAM centroid than to its HAM
 * centroid (cosine margin). Positive score = spam-leaning; negative = ham.
 */

/** Cosine similarity of two equal-length vectors. Returns 0 for a zero vector. */
export function cosineSimilarity(a: number[], b: number[]): number {
  let dot = 0;
  let na = 0;
  let nb = 0;
  const n = Math.min(a.length, b.length);
  for (let i = 0; i < n; i++) {
    dot += a[i] * b[i];
    na += a[i] * a[i];
    nb += b[i] * b[i];
  }
  if (na === 0 || nb === 0) return 0;
  return dot / (Math.sqrt(na) * Math.sqrt(nb));
}

/** Elementwise average of a set of vectors → the centroid. null if empty. */
export function averageVectors(vectors: number[][]): number[] | null {
  if (vectors.length === 0) return null;
  const dim = vectors[0].length;
  const sum = new Array<number>(dim).fill(0);
  for (const vec of vectors) {
    for (let i = 0; i < dim; i++) sum[i] += vec[i];
  }
  return sum.map((s) => s / vectors.length);
}

/**
 * Score a query vector against the spam & ham centroids.
 *
 * Returns the cosine MARGIN: sim(vec, spamCentroid) - sim(vec, hamCentroid),
 * in [-2, 2] (typically small). Higher = more spam-like.
 *
 * Returns null (neutral, no signal) when either centroid is missing — the
 * classifier MUST NOT decide without both sides of the corpus (cold start).
 */
export function classifyByCentroid(
  vec: number[],
  spamCentroid: number[] | null,
  hamCentroid: number[] | null,
): number | null {
  if (!spamCentroid || !hamCentroid) return null;
  return cosineSimilarity(vec, spamCentroid) - cosineSimilarity(vec, hamCentroid);
}
