// owner-wip: how many owner steps wait on one repo, and which are past the expiry window.
// A port of the waiting-step rules in the private `master dark` tool (src/dark/index.js and
// default.master-dark.yml), cut down to what one repo's PRs show: no code flags, no Vercel env
// names, no "gone from the code" signal. Pure: same PRs, same --now, same answer. No AI.
//
// A step waits when it sits under "## Needed from the owner" in a merged PR (or the PR is open and
// held: `hold` or a `gate:*` label) and is not: ticked, already answered, a pre-merge step the merge
// settled, a line that asks for nothing, overtaken (score >= 3), or dark on purpose.

const DAY = 864e5;

export const DEFAULTS = { limit: 5, expiryDays: 30, windowDays: 60, dormantDays: 60, killThreshold: 3 };

const rx = (s) => new RegExp(s, 'i');
export const RULES = {
  moot: rx(String.raw`\b(review (and|&) merge|approve merging|merge yes on|merge needs your|don.t merge (before|until)|merge (this |it )?first|(confirm|check|open|probe|play|visit) (on )?the (vercel )?preview|preview (for this branch|builds?)|merge (it |this |them )?(when|if|once|after)|(owner )?go-?ahead to merge|(your )?yes to merge|before merg(e|ing)|merge order|on (the|this) (vercel )?preview|preview (check|url|deploy)|(check|open|probe) the (vercel )?preview|on this head|(final|this) pr head|draft (only|pr)|not merged by me|nothing (here )?is merged|leave it unmerged|merging (it )?(stays|is) your call|approve this pin|merge decision|tick once you.ve looked)`),
  answered: rx(String.raw`\b(already (done|set|merged|confirmed|in place|logged|live|approved)|\(done\b|done (on )?(oct|nov|dec)\b|condition: met|confirmed \((oct|nov|dec)|waived|owner (go-?ahead|confirmed|approved)\b|: "yes\b)`),
  ask: rx(String.raw`\b(set|set up|add|keep|leave|wire|hook up|enter|paste|fill|flip|turn|enable|disable|merge|review|confirm|check|decide|choose|approve|create|point|connect|post|publish|sign|run|open|tick|reply|rotate|upload|record|pick|send|supply|recruit|have|install|buy|verify|test|look|change|update|remove|delete|move|repoint|regenerate|register|configure|give|provide|share|answer|tell|redeploy|deploy|rerun|re-run|listen|watch|read|visit|try|fix|switch|grant|invite|schedule|email|call|file|transfer|renew|pay|order|spot-check|re-check|recheck|make sure|need(s|ed)? (you|your|the owner)|your (call|yes|go-?ahead|decision|ok|word)|yes/no|must be set|has to be set|should be set|needs? to be set)\b|\?\s*$`),
  keep: rx(String.raw`\b(dark on purpose|fake[- ]door|demand test|smoke test page|a/b test|test window|(stays?|leave (it|them)?|keep (it|them|the page)?) (off|dark|hidden|unset|up) (in production )?(until|till)|off (in production )?until (launch|ready|you|we|the)|hold (off )?until)\b`),
  parkedTitle: rx(String.raw`\b(repo(sitory)? is paused|pause[ds]? (the )?(repo|app|product)|sunset (the )?(repo|app|product)|park(ed)? (the )?(repo|app|product)|archive (the )?(repo|app))\b`),
  plumbingTitle: rx(String.raw`^(ci|chore|build|docs?|test|tests|style|refactor\(ci\))(\([^)]*\))?!?:|^bump(s|ed)?\b|\bdependabot\b|\brenovate\b|\b(slack|hibot) (ci|wiring|notify)\b|\bshipping kit\b|\bagent[- ]kit\b|\bpin bump\b|\bmodel (id|ids|upgrade)\b|\blive[- ]check\b`),
};

// Step kinds in match order (first wins). Only `merge` changes the count (a merge step on a
// merged PR is moot); the rest are kept so a step lands in the same kind as in master dark.
export const KINDS = [
  ['legal', String.raw`\b(lawyer|attorney|counsel|legal review|terms of (service|use)|privacy policy|coppa|ferpa|gdpr|llc|trademark)\b`],
  ['decision', String.raw`\b(decide|decision|choose|pick (one|a|the|between)|whether to|your call|sign[- ]off on|approve (the )?(copy|wording|price|pricing|design|plan)|which (one|option))\b`],
  ['flag', String.raw`\b(flip|turn (it |them )?on|switch on|enable|set\b[^.\n]{0,40}=\s*` + '`' + String.raw`?(true|1|on|yes)\b)`],
  ['github-secret', String.raw`\b(github (actions )?secrets?|repo(sitory)? secrets?|gh secret|actions secret|personal access token|\bpat\b)`],
  ['env-var', String.raw`\b(env(ironment)? var(iable)?s?|vercel env|in vercel|vercel (project )?settings|\.env)\b|\bset ` + '`' + String.raw`?[A-Z][A-Z0-9]*_[A-Z0-9_]+`],
  ['stripe', String.raw`\b(stripe|webhook|price id|payment link|checkout)\b`],
  ['dns', String.raw`\b(dns|cname|a record|txt record|nameservers?|godaddy|domain|subdomain|resend (domain|verify))\b`],
  ['merge', String.raw`\b(merge|approve (the |this )?pr|review (and merge|the pr|pr)|gate:owner-ok)\b|#\d+`],
  ['account', String.raw`\b(sign up|signup|create (a |an |the )?\w*\s?account|register|connect (your|the|a) .{0,30}account|install the .{0,30}app|api key|oauth (app|client))\b`],
  ['post', String.raw`\b(post|publish|share|announce|outreach|send (the|an?|this) (email|post|message|note)|tweet|linkedin|reddit|newsletter|submit (to|the))\b`],
  ['review', String.raw`\b((human|native|legal|security|voice|copy|counsel|expert|spanish|accessibility|lawyer|design|code) review|review (of|the) (wording|copy|text|terms|privacy|policy|letters?|prompt)|penetration test|pen test|(spanish|native) speaker|have .{0,40} checked)\b`],
  ['check', String.raw`\b(confirm|verify|check|test|look (at|over)|review|try|smoke)\b`],
].map(([id, s]) => ({ id, re: rx(s) }));

export const kindOf = (text) => (KINDS.find((k) => k.re.test(text)) || { id: 'manual' }).id;

// ---------- reading PR bodies ----------

const OWNER_HEAD = /^#{2,4}\s*needed from (the )?owner\b[^\n]*$/im;
export function ownerSection(body) {
  const text = String(body || '').replace(/\r\n/g, '\n');
  const m = text.match(OWNER_HEAD);
  if (!m) return null;
  const rest = text.slice(m.index + m[0].length);
  const end = rest.search(/^\s*(#{1,4}\s|---\s*$|___\s*$|\*\*\*\s*$|<!--|_Generated by|🤖 Generated)/m);
  const sec = (end < 0 ? rest : rest.slice(0, end)).trim();
  return sec ? sec.slice(0, 4000) : null;
}

const NOTHING = /^(\*\*)?(none|nothing|n\/?a|no(thing)? (owner )?(action|step)s?( needed| required)?|no action needed|nothing needed|not applicable|no owner steps?|nothing (to do|for the owner))\b/i;
export function ownerSteps(section) {
  const steps = [];
  let cur = null;
  let sawList = false;
  for (const raw of String(section || '').split('\n')) {
    const line = raw.replace(/\s+$/, '');
    const item = line.match(/^\s{0,3}(?:[-*+]|\d{1,2}[.)])\s+(\[([ xX])\]\s+)?(.*)$/);
    if (item) {
      sawList = true;
      if (cur) steps.push(cur);
      cur = { text: item[3].trim(), done: item[2] ? item[2].toLowerCase() === 'x' : false };
    } else if (cur && line.trim() && (/^\s{2,}/.test(raw) || sawList)) {
      cur.text += ` ${line.trim()}`;
    } else if (!sawList && line.trim()) {
      if (!cur) cur = { text: line.trim(), done: false };
      else cur.text += ` ${line.trim()}`;
    }
  }
  if (cur) steps.push(cur);
  return steps
    .map((s) => ({ ...s, text: s.text.replace(/\s+/g, ' ').trim() }))
    .filter((s) => s.text && !NOTHING.test(s.text.replace(/^[*_`]+/, '')) && !/^(after merge|before merge)\b/i.test(s.text));
}

// PR numbers a body says it replaces, supersedes or reverts.
export function refsIn(body) {
  const out = new Set();
  for (const m of String(body || '').matchAll(/\b(replaces|supersedes|reverts|undoes|obsoletes|instead of)\s+(?:PR\s*)?#(\d+)/gi)) out.add(Number(m[2]));
  return [...out];
}

const norm = (s) => String(s || '').replace(/\s\(#\d+\)\s*$/, '').replace(/\s+/g, ' ').trim().toLowerCase();
const stripTag = (t) => String(t || '').replace(/^\s*(\[[^\]]{1,20}\]|draft:|wip:)\s*/i, '');
// What a revert PR's title says it reverts: { number?, title? } or null.
export function revertOf(title) {
  const t = stripTag(title);
  const quoted = t.match(/^Revert\s+"(.+)"/i);
  if (quoted) {
    const n = quoted[1].match(/\(#(\d+)\)\s*$/);
    return n ? { number: Number(n[1]), title: norm(quoted[1]) } : { title: norm(quoted[1]) };
  }
  const pre = t.match(/^revert(\([^)]*\))?!?:\s*(.+)$/i) || t.match(/^Revert\s+(#\d+|PR\s*#?\d+)\b/i);
  if (pre) {
    const rest = pre[2] || pre[1];
    const n = rest.match(/#(\d+)/);
    return n ? { number: Number(n[1]) } : { title: norm(rest) };
  }
  return null;
}

// ---------- dates in step text ----------

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
const toIso = (y, m, d) => {
  const t = Date.UTC(y, m, d);
  return Number.isNaN(t) ? null : new Date(t).toISOString().slice(0, 10);
};
// The latest window end a step names ("until Dec 27", "kill date 2026-12-27", "expires 12/27").
export function windowEnd(text, writtenAt) {
  const t = String(text || '');
  const ref = writtenAt ? new Date(writtenAt) : new Date();
  const cue = '(?:until|till|through|thru|by|before|expires?|expiry|kill(?: date| by| on)?|ends?(?: on)?|window(?: ends| closes)?(?: on)?|deadline|re-?check(?: on)?|after)';
  const dates = [];
  for (const m of t.matchAll(new RegExp(`${cue}\\s*:?\\s*(\\d{4})-(\\d{2})-(\\d{2})`, 'gi'))) dates.push(toIso(+m[1], +m[2] - 1, +m[3]));
  const mon = `(${MONTHS.join('|')})[a-z]*\\.?`;
  for (const m of t.matchAll(new RegExp(`${cue}\\s*:?\\s*${mon}\\s+(\\d{1,2})(?:st|nd|rd|th)?(?:,?\\s*(\\d{4}))?`, 'gi'))) {
    const mi = MONTHS.indexOf(m[1].slice(0, 3).toLowerCase());
    let y = m[3] ? +m[3] : ref.getUTCFullYear();
    if (!m[3]) {
      const years = [y - 1, y, y + 1];
      const cand = years.map((yy) => Date.UTC(yy, mi, +m[2]));
      y = years[cand.reduce((best, c, i) => (Math.abs(c - ref) < Math.abs(cand[best] - ref) ? i : best), 0)];
      if (Date.UTC(y, mi, +m[2]) < ref.getTime() - 7 * DAY) y += 1;
    }
    dates.push(toIso(y, mi, +m[2]));
  }
  for (const m of t.matchAll(new RegExp(`${cue}\\s*:?\\s*(\\d{1,2})/(\\d{1,2})(?:/(\\d{4}))?\\b`, 'gi'))) {
    let y = m[3] ? +m[3] : ref.getUTCFullYear();
    if (!m[3] && Date.UTC(y, +m[1] - 1, +m[2]) < ref.getTime() - 7 * DAY) y += 1;
    dates.push(toIso(y, +m[1] - 1, +m[2]));
  }
  const ok = dates.filter(Boolean).sort();
  return ok.length ? ok[ok.length - 1] : null;
}

// An explicit end date written at merge: "(expires 2026-12-28)".
export function expiresMarker(text) {
  const m = String(text || '').match(/\b(?:dark-)?expires?\s*[:=]?\s*(\d{4}-\d{2}-\d{2})\b/i);
  return m ? m[1] : null;
}

// ---------- the count ----------

const ageDays = (at, now) => (at ? Math.max(0, Math.floor((now - new Date(at)) / DAY)) : null);
const lower = (xs) => (xs || []).map((x) => String(x).toLowerCase());

// prs:  merged PRs in the window { number, title, body, labels, bot, mergedAt }
// open: open PRs { number, title, labels, createdAt }
// Returns { waiting, overdue, limit, over, steps, settled } where steps are the waiting ones.
export function countWaiting({ repo = '', prs = [], open = [] }, opts = {}) {
  const o = { ...DEFAULTS, ...opts };
  const now = new Date(o.now || Date.now());
  const merged = [...prs].filter((p) => p.mergedAt).sort((a, b) => String(a.mergedAt).localeCompare(String(b.mergedAt)) || a.number - b.number);
  const openSet = new Set(open.map((p) => p.number));

  const product = [...merged].reverse().find((p) => !p.bot && !RULES.plumbingTitle.test(p.title) && !revertOf(p.title));
  const dormant = !product || ageDays(product.mergedAt, now) > o.dormantDays;
  const parkedPr = [...merged].reverse().find((p) => RULES.parkedTitle.test(p.title));

  const rows = [];
  for (const p of merged) {
    const sec = ownerSection(p.body);
    if (!sec) continue;
    for (const s of ownerSteps(sec)) rows.push({ text: s.text, checked: s.done, pr: p, at: p.mergedAt, origin: 'owner-step', kind: kindOf(s.text) });
  }
  for (const p of open) {
    const labels = lower(p.labels);
    const gates = labels.filter((l) => l.startsWith('gate:') && l !== 'gate:owner-ok');
    if (!gates.length && !labels.includes('hold')) continue;
    rows.push({ text: `Name PR #${p.number} to merge it (${gates.length ? gates.join(', ') : 'hold'}): ${p.title}`, checked: false, pr: p, at: p.createdAt, origin: 'gated-pr', kind: 'merge' });
  }

  const steps = [];
  const settled = { done: 0, moot: 0, note: 0, kill: 0, keep: 0 };
  for (const r of rows) {
    r.age = ageDays(r.at, now);
    let score = 0;
    if (parkedPr) score += 3;
    if (r.origin === 'owner-step') {
      const later = merged.filter((p) => p.mergedAt > r.at && p.number !== r.pr.number);
      const rev = later.find((p) => { const t = revertOf(p.title); return t && (t.number === r.pr.number || (t.title && t.title === norm(r.pr.title))); });
      if (rev) score += 3;
      const rep = later.find((p) => refsIn(p.body).includes(r.pr.number));
      if (rep && rep !== rev) score += 2;
    }
    const expires = expiresMarker(r.text);
    const win = expires || windowEnd(r.text, r.at);
    if (win && new Date(`${win}T23:59:59Z`) < now) score += 2;
    if (dormant) score += 1;
    r.overdue = (r.age != null && r.age > o.expiryDays) || Boolean(expires && new Date(`${expires}T23:59:59Z`) < now);

    if (r.checked) { settled.done++; continue; }
    if (r.origin === 'owner-step') {
      if (RULES.answered.test(r.text)) { settled.done++; continue; }
      const openRefs = [...r.text.matchAll(/#(\d+)/g)].map((m) => Number(m[1])).filter((n) => n !== r.pr.number && openSet.has(n));
      if (!(r.kind === 'merge' && openRefs.length) && (RULES.moot.test(r.text) || r.kind === 'merge')) { settled.moot++; continue; }
      if (!RULES.ask.test(r.text)) { settled.note++; continue; }
    }
    if (score >= o.killThreshold) { settled.kill++; continue; }
    if (RULES.keep.test(r.text)) { settled.keep++; continue; }
    steps.push({ text: r.text, number: r.pr.number, age: r.age, overdue: r.overdue, kind: r.kind, origin: r.origin });
  }
  steps.sort((a, b) => (b.age ?? -1) - (a.age ?? -1) || a.number - b.number);
  const overdue = steps.filter((s) => s.overdue).length;
  return { repo, waiting: steps.length, overdue, limit: o.limit, expiryDays: o.expiryDays, over: steps.length > o.limit, steps, settled };
}

// ---------- the message ----------

// One-line annotations (GitHub workflow commands) for the warning, or a plain notice when clear.
export function annotations(r) {
  const out = [];
  if (r.over) out.push(`::warning title=Owner WIP over ${r.limit}::${r.repo || 'This repo'} has ${r.waiting} owner steps waiting (limit ${r.limit}). Clear some before merging more work that needs the owner.`);
  if (r.overdue) out.push(`::warning title=Owner steps past ${r.expiryDays} days::${r.overdue} waiting owner step${r.overdue === 1 ? ' is' : 's are'} older than ${r.expiryDays} days.`);
  if (!out.length) out.push(`::notice title=Owner WIP::${r.waiting} owner step${r.waiting === 1 ? '' : 's'} waiting (limit ${r.limit}).`);
  return out;
}

const esc = (s) => String(s).replace(/\|/g, '\\|').replace(/\r?\n/g, ' ');
export function summaryMd(r, serverUrl = 'https://github.com') {
  const head = r.over
    ? `### ⚠️ Owner WIP: ${r.waiting} steps waiting (limit ${r.limit})`
    : `### Owner WIP: ${r.waiting} step${r.waiting === 1 ? '' : 's'} waiting (limit ${r.limit})`;
  const lines = [head, '', `${r.overdue} past ${r.expiryDays} days. Warning only: this check never fails. Tick a step's box in its PR once it's done.`, ''];
  if (r.steps.length) {
    lines.push('| Age | Step | PR |', '|---|---|---|');
    for (const s of r.steps.slice(0, 30)) {
      const link = r.repo ? `[#${s.number}](${serverUrl}/${r.repo}/pull/${s.number})` : `#${s.number}`;
      lines.push(`| ${s.age ?? '?'}d${s.overdue ? ' ⏰' : ''} | ${esc(s.text.slice(0, 160))} | ${link} |`);
    }
    if (r.steps.length > 30) lines.push('', `…and ${r.steps.length - 30} more.`);
  }
  lines.push('', `Set aside: ${r.settled.done} done, ${r.settled.moot} settled by the merge, ${r.settled.note} notes, ${r.settled.kill} overtaken, ${r.settled.keep} dark on purpose.`);
  return `${lines.join('\n')}\n`;
}
