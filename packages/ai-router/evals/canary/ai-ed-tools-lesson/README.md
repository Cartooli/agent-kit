# Canary freebie: EduConnect free lesson plan generator

- Repo: `Cartooli/ai-ed-tools` (live; not on the paused list). Endpoint `api/generate-lesson.js`, prompt `api/_lib/prompts/lesson.md`, vars built in `api/_lib/lesson-generator.js` (`buildLessonVars`).
- Why this one: it is the tip-of-funnel freebie (5 lesson plans a month, no signup), the output is a single structured JSON object that can be checked objectively, the prompt is already versioned, and production already runs a small model (`claude-haiku-5-5`), so the baseline is the cheapest thing we currently pay for.
- Provenance: `baseline-prompt.md` is a verbatim copy of `lesson.md` (header `version: 2026-10-13`) from `ai-ed-tools` at commit `36d408d1ab45bac0dfa1d3a58a61f2a5fae55918` (Dec 1, 2026). If the production prompt changes, update the copy in its own PR so the baseline stays honest.
- `inputs.json`: 20 synthetic inputs. No real teacher, student or school data. Each has an id, the generator's form fields, and optional objective-check hints (`mustMention`, `forbidOutput`).
- `tuned-prompt.md`: a candidate prompt variant (same output contract, stricter wording). The weekly loop may propose more; a winner only ever ships as a draft PR for the owner.
- `rubric.md`: what the judge model scores.
- Nothing here touches the live app, its traffic, its keys or its quota.
