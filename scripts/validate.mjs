// Checks everything Claude writes before it goes into the app.
// Anything broken is fixed or dropped, so a bad answer can never crash the app.

export const TOPICS = ["politics","world","economy","education","justice","environment","tech","health","sport","culture"];
export const slug = s => String(s || "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 40) || "story";
const str = (v, max = 600) => typeof v === "string" && v.trim() ? v.trim().slice(0, max) : null;

function cleanStory(raw, { links, outletNames }, used) {
  if (!raw || typeof raw !== "object") return null;
  const short = str(raw.short, 80), why = str(raw.why, 300);
  const summary = (Array.isArray(raw.summary) ? raw.summary : []).map(p => str(p, 500)).filter(Boolean).slice(0, 3);
  if (!short || !why || summary.length < 1) return null;
  // sources must be real links we actually fetched: stops made-up URLs
  const sources = (raw.sources || []).filter(x => x && links.has(x.url))
    .map(x => ({ o: outletNames[x.o] ? x.o : Object.keys(outletNames).find(k => outletNames[k] === x.o) || "news", name: outletNames[x.o] || x.o, t: str(x.t, 40) || "News report", url: x.url }));
  if (!sources.length) return null;
  const q = raw.quiz || {}, opts = (q.options || []).map(o => str(o, 120)).filter(Boolean);
  if (!str(q.q) || opts.length < 2 || !(q.a >= 0 && q.a < opts.length)) return null;
  const poll = raw.poll || {}, popts = (poll.options || []).map(o => str(o, 60)).filter(Boolean).slice(0, 4);
  let id = slug(raw.id || short); while (used.has(id)) id += "-2"; used.add(id);
  return {
    id, topic: TOPICS.includes(raw.topic) ? raw.topic : "world", where: str(raw.where, 40) || "World",
    short, summary, why, sources,
    quiz: { q: str(q.q, 200), options: opts, a: q.a },
    poll: { q: str(poll.q, 160) || "What do you think?", options: popts.length >= 2 ? popts : ["Yes", "No", "Not sure"] },
    updates: []
  };
}

function cleanGames(g = {}, stories, titles) {
  const out = {};
  const qs = (Array.isArray(g.recap) ? g.recap : []).filter(r => str(r.q) && Array.isArray(r.o) && r.o.length >= 2 && r.a >= 0 && r.a < r.o.length)
    .map(r => ({ q: str(r.q, 200), o: r.o.map(o => str(o, 120)).filter(Boolean), a: r.a })).filter(r => r.a < r.o.length);
  // if the recap is too short, top it up with the stories' own questions
  for (const s of stories) if (qs.length < 6) qs.push({ q: s.quiz.q, o: s.quiz.options, a: s.quiz.a });
  out.recap = qs.slice(0, 6);
  out.fake = (Array.isArray(g.fake) ? g.fake : []).filter(r => Array.isArray(r.items) && r.items.length === 3
      && r.items.filter(i => i.real === false).length === 1
      && r.items.filter(i => i.real === true).every(i => titles.has(String(i.h || "").toLowerCase())))
    .map(r => ({ mode: "fake", items: r.items.map(i => ({ h: str(i.h, 160), real: !!i.real, ...(i.real ? { o: str(i.o, 40) || "" } : {}) })), tip: str(r.tip, 200) || "If only one site has it, be suspicious." }))
    .slice(0, 3);
  const c = g.connections;
  if (c && Array.isArray(c.groups) && c.groups.length === 4) {
    const groups = c.groups.map((x, i) => ({ name: str(x.name, 60), words: (x.words || []).map(w => String(w).toUpperCase().replace(/[^A-Z]/g, "")).filter(Boolean), lvl: i }));
    const all = groups.flatMap(x => x.words);
    if (groups.every(x => x.name && x.words.length === 4) && new Set(all).size === 16) out.connections = { groups, note: str(c.note, 200) || "" };
  }
  const w = g.word;
  if (w && /^[A-Za-z]{5}$/.test(w.answer || "")) out.word = { answer: w.answer.toUpperCase(), hint: str(w.hint, 160) || "Linked to today's news.", story: stories.find(s => s.id === w.story)?.id || stories[0].id, why: str(w.why, 240) || "" };
  return out;
}

export function validateEdition(raw, ctx) {
  const used = new Set(), idMap = {};
  const stories = [];
  for (const s of raw.stories || []) { const before = s?.id; const c = cleanStory(s, ctx, used); if (c) { stories.push(c); idMap[before] = c.id; idMap[slug(before)] = c.id; } }
  const ids = new Set(stories.map(s => s.id));
  const pick = l => (l || []).map(id => idMap[id] || id).filter(id => ids.has(id));
  let top = [...new Set(pick(raw.top))].slice(0, 10);
  for (const s of stories) if (top.length < 10 && !top.includes(s.id)) top.push(s.id);
  const more = stories.map(s => s.id).filter(id => !top.includes(id));
  if (top.length < 5) throw new Error(`Only ${top.length} usable stories; keeping yesterday's edition.`);
  const glossary = {};
  for (const [k, v] of Object.entries(raw.glossary || {}).slice(0, 10)) if (str(k, 40) && str(v, 220)) glossary[k] = v;
  return { date: ctx.date, updated: new Date().toISOString(), top, more, stories, glossary, games: cleanGames(raw.games, stories, ctx.titles) };
}

export function validateUpdate(raw, { links, outletNames, today }) {
  let count = 0;
  const now = new Date(Date.now() + 2 * 3600e3).toISOString().slice(0, 10);
  for (const u of raw.updates || []) {
    const s = today.stories.find(x => x.id === u.id), x = str(u.x, 200);
    if (!s || !x || !links.has(u.url)) continue;
    s.updates = s.updates || [];
    s.updates.push({ d: now, x });
    if (!s.sources.find(y => y.url === u.url)) s.sources.push({ o: outletNames[u.o] ? u.o : "news", name: outletNames[u.o] || u.o, t: "Latest update", url: u.url });
    count++;
  }
  const used = new Set(today.stories.map(s => s.id));
  for (const b of (raw.breaking || []).slice(0, 2)) {
    const s = cleanStory(b, { links, outletNames }, used);
    if (s) { s.breaking = true; today.stories.push(s); today.more.unshift(s.id); count++; }
  }
  return { count };
}
