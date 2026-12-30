// Currents news robot
// -------------------
// Runs on a schedule (see .github/workflows/daily-news.yml).
//  * First run of the day (South African time): builds a brand-new edition:
//    10 top stories + more stories, a question and poll for each, and new games.
//  * Later runs the same day: adds "What's new" updates to today's stories
//    and up to 2 breaking stories.
// It reads headlines from the news feeds in feeds.json, asks Claude to write
// short, simple explanations in its own words, checks everything, and saves:
//    data/today.json, data/YYYY-MM-DD.json and data/index.json
//
// Run by hand:  node scripts/update-news.mjs            (auto: new edition or update)
//               node scripts/update-news.mjs --new      (force a new edition)
//               node scripts/update-news.mjs --publish  (publish data/draft.json)
// Settings (environment variables):
//    ANTHROPIC_API_KEY   required
//    PUBLISH_MODE        "auto" (default) publishes straight away,
//                        "review" saves data/draft.json for you to check first
//    CLAUDE_MODEL        optional, defaults to claude-sonnet-5-5

import fs from "node:fs/promises";
import path from "node:path";
import { XMLParser } from "fast-xml-parser";
import { validateEdition, validateUpdate } from "./validate.mjs";

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), "..");
const DATA = path.join(ROOT, "data");
const MODEL = process.env.CLAUDE_MODEL || "claude-sonnet-5-5";
const MODE = process.env.PUBLISH_MODE || "auto";
const args = new Set(process.argv.slice(2));

const sastDate = (d = new Date()) => new Date(d.getTime() + 2 * 3600e3).toISOString().slice(0, 10);
const log = (...a) => console.log("[currents]", ...a);
const readJSON = async (f, fallback = null) => { try { return JSON.parse(await fs.readFile(f, "utf8")); } catch { return fallback; } };
const writeJSON = (f, obj) => fs.writeFile(f, JSON.stringify(obj, null, 1) + "\n");

/* ---------- 1. Read the news feeds ---------- */
const clean = (s = "") => String(s).replace(/<[^>]*>/g, " ").replace(/&nbsp;/g, " ").replace(/&amp;/g, "&").replace(/&#8217;|&rsquo;/g, "'").replace(/&#8216;|&lsquo;/g, "'").replace(/&#8220;|&#8221;|&ldquo;|&rdquo;/g, '"').replace(/&[a-z#0-9]+;/gi, " ").replace(/\s+/g, " ").trim();

async function readFeeds(hours = 30) {
  const { feeds } = await readJSON(path.join(ROOT, "scripts", "feeds.json"));
  const parser = new XMLParser({ ignoreAttributes: false });
  const since = Date.now() - hours * 3600e3;
  const items = [];
  await Promise.all(feeds.map(async f => {
    try {
      const res = await fetch(f.url, { headers: { "user-agent": "CurrentsNewsBot/1.0 (+student news app)" }, signal: AbortSignal.timeout(20000) });
      if (!res.ok) throw new Error("HTTP " + res.status);
      const xml = parser.parse(await res.text());
      let list = xml?.rss?.channel?.item || xml?.feed?.entry || [];
      if (!Array.isArray(list)) list = [list];
      let n = 0;
      for (const it of list.slice(0, 40)) {
        const title = clean(it.title?.["#text"] ?? it.title);
        const link = typeof it.link === "string" ? it.link : (it.link?.["@_href"] || it.guid?.["#text"] || it.guid || "");
        const when = Date.parse(it.pubDate || it.published || it.updated || it["dc:date"] || "") || Date.now();
        if (!title || !/^https?:\/\//.test(link) || when < since) continue;
        items.push({ outlet: f.outlet, name: f.name, region: f.region, title, link, desc: clean(it.description || it.summary || "").slice(0, 300), when });
        n++;
      }
      log(`feed ok: ${f.name} (${n} recent)`);
    } catch (e) { log(`feed skipped: ${f.name}: ${e.message}`); }
  }));
  // drop exact duplicate headlines
  const seen = new Set();
  return items.sort((a, b) => b.when - a.when).filter(i => { const k = i.title.toLowerCase(); if (seen.has(k)) return false; seen.add(k); return true; });
}

/* ---------- 2. Ask Claude ---------- */
async function claude(system, user, maxTokens = 16000) {
  const key = process.env.ANTHROPIC_API_KEY;
  if (!key) throw new Error("ANTHROPIC_API_KEY is not set");
  for (let attempt = 1; attempt <= 3; attempt++) {
    const res = await fetch("https://api.anthropic.com/v1/messages", {
      method: "POST",
      headers: { "content-type": "application/json", "x-api-key": key, "anthropic-version": "2023-06-01" },
      body: JSON.stringify({ model: MODEL, max_tokens: maxTokens, system, messages: [{ role: "user", content: user }] })
    });
    if (res.ok) {
      const out = await res.json();
      const text = out.content.filter(c => c.type === "text").map(c => c.text).join("");
      const json = text.slice(text.indexOf("{"), text.lastIndexOf("}") + 1);
      try { return JSON.parse(json); } catch { log(`attempt ${attempt}: reply wasn't valid JSON, retrying`); continue; }
    }
    log(`attempt ${attempt}: API error ${res.status}: ${(await res.text()).slice(0, 200)}`);
    await new Promise(r => setTimeout(r, 5000 * attempt));
  }
  throw new Error("Claude didn't return usable JSON after 3 tries");
}

const STYLE = `You write for Currents, a news app for South African teenagers (about 13 to 19).
Rules:
- Write in your OWN words, in simple, friendly South African English. Never copy sentences from the headlines or descriptions.
- Be accurate and neutral. Only state facts that are in the headlines/descriptions you're given. If unsure, leave it out.
- On political or contested topics, describe what each side says. Don't take sides.
- Nothing graphic. For deaths, crime or disasters, be factual and calm, with no gory detail. Do NOT skip big serious stories (attacks, wars, disasters) just because they are upsetting, especially in Africa: tell them gently.
- Never include personal information about private individuals or children.
- Topics must be one of: politics, world, economy, education, justice, environment, tech, health, sport, culture.
- Output ONLY valid JSON, no markdown.`;

/* ---------- 3a. Build a new edition ---------- */
async function newEdition(items, yesterday) {
  const list = items.slice(0, 160).map((i, n) => `${n}. [${i.name} | ${i.region}] ${i.title} :: ${i.desc} :: ${i.link}`).join("\n");
  const avoid = yesterday ? `Yesterday's top stories (pick DIFFERENT top stories today): ${yesterday.top.map(id => yesterday.stories.find(s => s.id === id)?.short).filter(Boolean).join("; ")}` : "";
  const prompt = `Today's date: ${sastDate()}.
Here are the latest headlines from trusted outlets (number. [outlet | region] headline :: description :: link):
${list}

${avoid}

Pick 10 TOP stories and 5 MORE stories for today's edition.
- The top 10 must mix South African and world news (at least 2 of each) and cover at least 4 different topics. Include at least one lighter or "niche" story (science, culture, sport, tech, animals).
- Prefer stories covered by several outlets. Group headlines about the same event into one story.
For every story write:
{"id": short-kebab-id, "topic", "where": place in a few words, "short": headline in your own words (max 8 words),
 "summary": [2 short paragraphs, each max 55 words], "why": one sentence on why it matters to a teen in SA (max 35 words),
 "sources": [{"o": outlet key from the list below, "t": "News report", "url": a link copied EXACTLY from the list}],
 "quiz": {"q": a question answerable from the summary, "options": [3 short options], "a": index of the right one},
 "poll": {"q": an opinion question about the issue, "options": [2-4 short options]}}
Outlet keys: ${[...new Set(items.map(i => i.outlet + "=" + i.name))].join(", ")}.
Also write:
- "glossary": up to 8 tricky words used in your summaries with a one-sentence teen-friendly meaning, as {"word": "meaning"}.
- "games": {
   "recap": 6 questions about today's stories, each {"q","o":[3 options],"a"},
   "fake": 3 rounds. Each round {"mode":"fake","items":[3 headlines], "tip": one sentence on spotting fake news}. Each round has 2 REAL headlines copied from the list (with "real":true, "o": outlet name) and 1 made-up but believable, harmless headline (with "real":false). Never make up anything about a real person doing something bad.
   "connections": {"groups":[4 groups of 4 UPPERCASE single words, each {"name","words":[4],"lvl":0..3}], "note": one sentence}. Words must all be different. Link them to this week's news where possible.
   "word": {"answer": a 5-letter UPPERCASE English word linked to a story, "hint": one sentence, "story": that story's id, "why": one sentence explaining the word}
  }
Return: {"top":[10 ids], "more":[5 ids], "stories":[15 stories], "glossary":{...}, "games":{...}}`;
  return claude(STYLE, prompt);
}

/* ---------- 3b. Update today's edition ---------- */
async function updateEdition(items, today) {
  const known = new Set(today.stories.flatMap(s => s.sources.map(x => x.url)));
  const fresh = items.filter(i => !known.has(i.link)).slice(0, 100);
  if (!fresh.length) return null;
  const list = fresh.map((i, n) => `${n}. [${i.name} | ${i.region}] ${i.title} :: ${i.desc} :: ${i.link}`).join("\n");
  const stories = today.stories.map(s => `${s.id}: ${s.short} — ${s.summary.join(" ")}`).join("\n");
  const prompt = `Time now (SA): ${new Date(Date.now() + 2 * 3600e3).toISOString().slice(0, 16).replace("T", " ")}.
Today's stories in the app:
${stories}

New headlines since the morning:
${list}

1. For any of today's stories that has a real new development in the new headlines, write ONE update line (max 25 words, your own words): {"id": story id, "x": update, "url": link copied exactly from the list, "o": outlet key}.
2. If there is a genuinely big new story not covered yet, add it as "breaking" (max 2), using the same story format as before:
{"id","topic","where","short","summary":[2 paragraphs],"why","sources":[{"o","t","url"}],"quiz":{"q","options":[3],"a"},"poll":{"q","options":[2-4]}}
Outlet keys: ${[...new Set(fresh.map(i => i.outlet + "=" + i.name))].join(", ")}.
If nothing important changed, return empty lists. Return: {"updates":[...], "breaking":[...]}`;
  return claude(STYLE, prompt, 8000);
}

/* ---------- 4. Save ---------- */
async function publish(edition) {
  await fs.mkdir(DATA, { recursive: true });
  await writeJSON(path.join(DATA, `${edition.date}.json`), edition);
  await writeJSON(path.join(DATA, "today.json"), edition);
  const index = await readJSON(path.join(DATA, "index.json"), { days: [] });
  index.days = [...new Set([...index.days, edition.date])].sort().slice(-60);
  await writeJSON(path.join(DATA, "index.json"), index);
  log(`published ${edition.date}: ${edition.top.length} top, ${edition.more.length} more`);
}

async function main() {
  if (args.has("--publish")) {
    const draft = await readJSON(path.join(DATA, "draft.json"));
    if (!draft) throw new Error("No data/draft.json to publish");
    draft.updated = new Date().toISOString();
    await publish(draft); await fs.rm(path.join(DATA, "draft.json")); return;
  }
  const date = sastDate();
  const current = await readJSON(path.join(DATA, "today.json"));
  const items = await readFeeds(args.has("--new") || current?.date !== date ? 30 : 10);
  log(`${items.length} headlines collected`);
  if (items.length < 15) throw new Error("Too few headlines collected; not changing anything.");
  const outletNames = Object.fromEntries(items.map(i => [i.outlet, i.name]));
  const links = new Set(items.map(i => i.link));
  const titles = new Set(items.map(i => i.title.toLowerCase()));

  if (args.has("--new") || !current || current.date !== date) {
    log("building a new edition for", date);
    const raw = await newEdition(items, current);
    const edition = validateEdition(raw, { links, titles, outletNames, date });
    if (MODE === "review") { await writeJSON(path.join(DATA, "draft.json"), edition); log("saved data/draft.json for review"); }
    else await publish(edition);
  } else {
    log("updating today's edition");
    const raw = await updateEdition(items, current);
    if (!raw) { log("no new headlines"); return; }
    const changes = validateUpdate(raw, { links, outletNames, today: current });
    if (!changes.count) { log("nothing important changed"); return; }
    current.updated = new Date().toISOString();
    await publish(current);
  }
}

main().catch(e => { console.error("[currents] FAILED:", e.message); process.exit(1); });
