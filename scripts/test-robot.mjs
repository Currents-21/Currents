// Offline test for the news robot: fakes the news feeds and Claude's replies,
// runs a new edition and an update in a temporary copy, and checks the output.
// Run: npm test
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { execFile } from "node:child_process";

const here = path.dirname(new URL(import.meta.url).pathname);
const tmp = await fs.mkdtemp(path.join(os.tmpdir(), "currents-"));
await fs.cp(path.join(here, ".."), tmp, { recursive: true, filter: s => !s.includes(".git") });
await fs.rm(path.join(tmp, "data"), { recursive: true, force: true });

// fake fetch, loaded before the robot via --import
await fs.writeFile(path.join(tmp, "mock.mjs"), `
const now = new Date().toUTCString();
const item = (o, n) => \`<item><title>\${o} headline \${n}</title><link>https://\${o}.example/story-\${n}</link><description>About story \${n} from \${o}.</description><pubDate>\${now}</pubDate></item>\`;
const story = (id, o, n) => ({ id, topic: "world", where: "Somewhere", short: "Story " + id, summary: ["Para one.", "Para two."], why: "It matters.",
  sources: [{ o, t: "News report", url: \`https://\${o}.example/story-\${n}\` }, { o, t: "Made up", url: "https://fake.example/nope" }],
  quiz: { q: "Question?", options: ["A", "B", "C"], a: 1 }, poll: { q: "Poll?", options: ["Yes", "No"] } });
globalThis.fetch = async (url, opts) => {
  url = String(url);
  if (url.includes("api.anthropic.com")) {
    const body = JSON.parse(opts.body); const prompt = body.messages[0].content;
    const reply = prompt.includes("New headlines since the morning")
      ? { updates: [{ id: "s1", x: "Something new happened.", url: "https://news24.example/story-2", o: "news24" }, { id: "s2", x: "Bad link", url: "https://nope.example" }],
          breaking: [story("breaking-one", "guardian", 2)] }
      : { top: ["s1", "s2", "s3", "s4", "s5"], more: ["s6", "s7", "bad"],
          stories: [1,2,3,4,5,6,7].map(n => story("s" + n, n % 2 ? "bbc" : "aljazeera", n)).concat([{ id: "bad", short: "No sources", summary: ["x"], why: "y", sources: [{ o: "x", url: "https://invented.example" }], quiz: { q: "q", options: ["a","b"], a: 0 } }]),
          glossary: { tariff: "A tax on imports." },
          games: { recap: [{ q: "R?", o: ["a","b","c"], a: 2 }],
            fake: [{ mode: "fake", items: [{ h: "BBC headline 1", real: true, o: "BBC" }, { h: "aljazeera headline 2", real: true, o: "AJ" }, { h: "Penguins elected mayor", real: false }], tip: "Check sources." },
                   { mode: "fake", items: [{ h: "Invented real headline", real: true }, { h: "x", real: true }, { h: "y", real: false }] }],
            connections: { groups: [["A",["ONE","TWO","SIX","TEN"]],["B",["RED","TAN","SKY","SEA"]],["C",["CAT","DOG","EMU","OWL"]],["D",["OAK","ELM","ASH","FIR"]]].map(([name, words]) => ({ name, words })), note: "Hi" },
            word: { answer: "trade", hint: "Hint", story: "s1", why: "Why" } } };
    return new Response(JSON.stringify({ content: [{ type: "text", text: JSON.stringify(reply) }] }), { status: 200 });
  }
  const o = url.includes("bbc") ? "bbc" : url.includes("aljazeera") ? "aljazeera" : url.includes("news24") ? "news24" : url.includes("dailymaverick") ? "dm" : url.includes("guardian") ? "guardian" : null;
  if (!o) return new Response("nope", { status: 404 });
  const n = o === "bbc" ? [1,3,5,7,9] : [2,4,6,8,10];
  return new Response(\`<rss><channel>\${n.map(k => item(o, k)).join("")}</channel></rss>\`, { status: 200 });
};`);

const run = (...a) => new Promise((res, rej) => execFile("node", ["--import", "./mock.mjs", "scripts/update-news.mjs", ...a],
  { cwd: tmp, env: { ...process.env, ANTHROPIC_API_KEY: "test" } }, (e, out, err) => { console.log(out + err); e ? rej(e) : res(); }));
const check = (ok, msg) => { console.log((ok ? "PASS " : "FAIL ") + msg); if (!ok) process.exitCode = 1; };

await run();
let t = JSON.parse(await fs.readFile(path.join(tmp, "data/today.json")));
check(t.top.length === 5, "5 top stories");
check(!t.stories.find(s => s.id === "bad"), "story with made-up links dropped");
check(t.stories.every(s => s.sources.every(x => !x.url.includes("fake.example"))), "made-up links removed");
check(t.games.recap.length === 6, "recap topped up to 6 questions");
check(t.games.fake.length === 1, "fake round with invented 'real' headline dropped");
check(t.games.connections?.groups.length === 4, "connections kept");
check(t.games.word?.answer === "TRADE", "word game kept");
const idx = JSON.parse(await fs.readFile(path.join(tmp, "data/index.json")));
check(idx.days.length === 1, "archive index written");

await run();
t = JSON.parse(await fs.readFile(path.join(tmp, "data/today.json")));
check(t.stories.find(s => s.id === "s1").updates.length === 1, "update added to story");
check(!t.stories.find(s => s.id === "s2").updates.length, "update with bad link ignored");
check(t.stories.find(s => s.id === "breaking-one")?.breaking === true, "breaking story added");
await fs.rm(tmp, { recursive: true, force: true });
