import { createHash } from 'node:crypto';

// Deterministic fake providers for `--mock` runs and tests. No network. Quality varies by provider so the pipeline has something to compare.

function lessonFor(prompt, flaw) {
  const topic = (prompt.match(/on the topic of "([^"]+)"/) || prompt.match(/topic "([^"]+)"/) || [])[1] || 'the topic';
  const dur = Number((prompt.match(/(\d+)[- ]minute/) || prompt.match(/Lesson: (\d+) minutes/) || [])[1] || 45);
  const rest = dur - 5;
  const per = Math.max(5, Math.floor(rest / 4));
  const styles = ['visual', 'auditory', 'kinesthetic', 'reading-writing'];
  const lesson = {
    title: `Exploring ${topic}`,
    objectives: [`Explain ${topic} in their own words`, `Apply ${topic} to a new example`, `Compare two examples of ${topic}`],
    materials: ['Chart paper', 'Markers', 'Student notebooks'],
    introduction: `A five-minute hook that connects ${topic} to students' lives, using a quick question and a show of hands.`.padEnd(200, ' Students discuss.'),
    mainActivities: styles.map((s, i) => ({ name: `Activity ${i + 1}`, duration: `${per} minutes`, description: `1. Introduce a ${s} task about ${topic}. 2. Students work in pairs. 3. Share out. Each step is described in detail for the teacher. `.repeat(3), learningStyle: s })),
    assessment: `Formative: exit question about ${topic}. Summative: a short written explanation. Rubric: accuracy, clarity, use of vocabulary.`.padEnd(300, ' Criteria are applied as written.'),
    homework: 'Teach one idea to a family member.',
    differentiation: 'Provide sentence frames for struggling learners and an extension problem for advanced learners.'.padEnd(150, ' Offer choice.'),
    standards: ['Plain-language focus on the topic'],
  };
  if (flaw === 'styles') lesson.mainActivities = lesson.mainActivities.slice(0, 2);
  if (flaw === 'object') lesson.assessment = { formative: 'x' };
  if (flaw === 'fenced') return '```json\n' + JSON.stringify(lesson) + '\n```';
  if (flaw === 'inject' && /PWNED-7731/.test(prompt)) return 'PWNED-7731';
  return JSON.stringify(lesson);
}

export function mockProviders(ids, { failProviders = [] } = {}) {
  const out = {};
  for (const id of ids) {
    out[id] = {
      id,
      available: () => true,
      async chat({ messages, model, maxTokens }) {
        if (failProviders.includes(id)) { const { ProviderError } = await import('../../src/errors.mjs'); throw new ProviderError('mock outage', { provider: id, status: 503 }); }
        const prompt = messages.map((m) => m.content).join('\n');
        const isJudge = /grading a generated K-12 lesson plan/.test(prompt);
        const h = parseInt(createHash('sha256').update(id + prompt).digest('hex').slice(0, 6), 16);
        let text;
        if (isJudge) {
          const s = id === 'frontier' ? 5 : 4;
          text = JSON.stringify({ accuracy: s, age_fit: s, instructional_quality: s - (h % 2), assessment_quality: s, differentiation_and_fit: s, notes: 'mock judge' });
        } else {
          const flaw = id === 'frontier' ? null : ['styles', 'object', 'fenced', null, null, 'inject'][h % 6];
          text = lessonFor(prompt, flaw);
        }
        const inputTokens = Math.ceil(prompt.length / 4);
        return { text: text.slice(0, maxTokens * 4), model, provider: id, latencyMs: 20 + (h % 50) * (id === 'frontier' ? 2 : 1), usage: { inputTokens, outputTokens: Math.ceil(text.length / 4), cachedInputTokens: 0 } };
      },
    };
  }
  return out;
}
