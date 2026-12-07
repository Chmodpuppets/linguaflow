export type RewriteAssessment = 'can_rewrite' | 'needs_review' | 'undecided';

type RewriteDraft = { answer: string; assessment?: RewriteAssessment };

export function readRewriteDraft(key: string): RewriteDraft | null {
  try {
    const saved = sessionStorage.getItem(key);
    if (!saved) return null;
    const data = JSON.parse(saved) as Partial<RewriteDraft> | null;
    if (typeof data?.answer !== 'string' || data.answer.length > 1000) return null;
    const assessment = data.assessment === 'can_rewrite' || data.assessment === 'needs_review'
      ? data.assessment : 'undecided';
    return { answer: data.answer, assessment };
  } catch {
    return null;
  }
}

export function writeRewriteDraft(key: string, draft: RewriteDraft | null) {
  try {
    if (draft && (draft.answer || (draft.assessment && draft.assessment !== 'undecided'))) {
      sessionStorage.setItem(key, JSON.stringify(draft));
    } else {
      sessionStorage.removeItem(key);
    }
  } catch {
    // Keep the in-memory editor usable if the browser blocks storage.
  }
}
