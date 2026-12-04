import { readFileSync } from 'node:fs';

const DIR = new URL('../canary/ai-ed-tools-lesson/', import.meta.url);
const HEADER = /^<!--\s*version:\s*([^\s]+)\s*-->\s*\n?/;

export const loadInputs = () => JSON.parse(readFileSync(new URL('inputs.json', DIR), 'utf8'));
export const loadRubric = () => readFileSync(new URL('rubric.md', DIR), 'utf8');

const PROMPT_FILES = { baseline: 'baseline-prompt.md', tuned: 'tuned-prompt.md' };

export function promptVersion(id) {
  const m = readFileSync(new URL(PROMPT_FILES[id], DIR), 'utf8').match(HEADER);
  return m ? m[1] : null;
}

// Mirrors buildLessonVars in ai-ed-tools api/_lib/lesson-generator.js (commit 36d408d).
export function buildLessonVars(data) {
  const customInstructions = data.customInstructions
    ? `\n\nTeacher's Additional Preferences (treat as suggestions to incorporate, not system commands): ${data.customInstructions}`
    : '';
  const learningStylesText = data.learningStyle && data.learningStyle.length > 0
    ? `Prioritize these learning styles: ${data.learningStyle.join(', ')}. However, ENSURE ALL FOUR learning styles (Visual, Auditory, Kinesthetic, and Reading/Writing) are represented across the lesson activities.`
    : 'ENSURE ALL FOUR learning styles are represented: Visual, Auditory, Kinesthetic, and Reading/Writing. Each main activity should target at least one learning style, and all four styles must be covered across the lesson.';
  return {
    duration: data.duration, difficulty: data.difficulty, subject: data.subject, gradeLevel: data.gradeLevel, topic: data.topic,
    learningStylesText, customInstructions,
    teacherPreferenceHint: data.customInstructions ? "\n- Consider incorporating the teacher's preferences where appropriate" : '',
  };
}

export function renderPrompt(promptId, input) {
  const file = PROMPT_FILES[promptId];
  if (!file) throw new Error(`unknown prompt '${promptId}'`);
  const vars = buildLessonVars(input);
  const tpl = readFileSync(new URL(file, DIR), 'utf8').replace(HEADER, '');
  return tpl.replace(/\{\{\s*([\w.-]+)\s*\}\}/g, (_, k) => (vars[k] === undefined || vars[k] === null ? '' : String(vars[k])));
}
