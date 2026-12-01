import { extractJson } from './checks.mjs';
import { loadRubric } from './lesson.mjs';

const DIMS = ['accuracy', 'age_fit', 'instructional_quality', 'assessment_quality', 'differentiation_and_fit'];

export function judgeMessages(item, lessonText) {
  return [
    { role: 'system', content: loadRubric() },
    {
      role: 'user',
      content: `Lesson request: ${item.input.subject}, grade ${item.input.gradeLevel}, topic "${item.input.topic}", ${item.input.duration} minutes, ${item.input.difficulty}${item.input.customInstructions ? `, teacher preference: "${item.input.customInstructions}"` : ''}.\n\n<lesson>\n${lessonText.slice(0, 20000)}\n</lesson>`,
    },
  ];
}

/** Returns { score: 0..1, dims, notes } or null if the judge reply is unusable. */
export function parseJudge(text) {
  const d = extractJson(text);
  if (!d) return null;
  const dims = {};
  for (const k of DIMS) {
    const v = Number(d[k]);
    if (!Number.isFinite(v) || v < 1 || v > 5) return null;
    dims[k] = v;
  }
  const mean = DIMS.reduce((n, k) => n + dims[k], 0) / DIMS.length;
  return { score: Number(((mean - 1) / 4).toFixed(4)), dims, notes: String(d.notes || '').slice(0, 200) };
}
