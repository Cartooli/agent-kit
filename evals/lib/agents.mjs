// Reads the kernel agent definitions (frontmatter + prompt) straight from the plugin,
// so the evals always test the prompts that ship.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { REPO_DIR } from './workspace.mjs';

export function loadAgent(name) {
  const text = readFileSync(join(REPO_DIR, 'plugins', 'kernel', 'agents', `${name}.md`), 'utf8');
  const m = text.match(/^---\n([\s\S]*?)\n---\n([\s\S]*)$/);
  if (!m) throw new Error(`agent ${name}: no frontmatter`);
  const meta = {};
  for (const line of m[1].split('\n')) {
    const kv = line.match(/^(\w+):\s*(.*)$/);
    if (kv) meta[kv[1]] = kv[2].trim();
  }
  return { name: meta.name || name, model: meta.model, tools: meta.tools || '(all)', description: meta.description, prompt: m[2].trim() };
}
