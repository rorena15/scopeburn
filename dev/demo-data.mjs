// Builds a fake, self-contained demo world for README screenshots: two git repos with ROADMAP.md files
// and five weeks of synthetic Claude Code logs. Nothing here comes from real usage.
// Usage: node dev/demo-data.mjs <outDir>   then run scopeburn with HOME/USERPROFILE=<outDir>/home.
import { execFileSync } from 'node:child_process';
import { mkdirSync, rmSync, writeFileSync, existsSync } from 'node:fs';
import path from 'node:path';

const out = path.resolve(process.argv[2] ?? 'demo-out');
if (existsSync(out)) rmSync(out, { recursive: true, force: true });
const home = path.join(out, 'home');
const logDir = path.join(home, '.claude', 'projects', 'demo');
mkdirSync(logDir, { recursive: true });

const DAY = 86400000;
const today = new Date();
today.setUTCHours(0, 0, 0, 0);
const d = (ago) => new Date(today.getTime() - ago * DAY).toISOString().slice(0, 10);

// Deterministic pseudo-random numbers so the screenshot is reproducible.
let seed = 42;
const rnd = () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648);

const projects = {
  'pixel-dungeon': {
    roadmap: (ago) => `# ROADMAP · pixel-dungeon
stage: beta

## v0.4 — combat
- [x] {combat.core} Turn-based combat loop ~L @decided(${d(34)}) @start(${d(33)}) @done(${d(28)})
- [x] {combat.ai} Enemy AI states ~M @decided(${d(30)}) @start(${d(27)}) @done(${d(24)})
- [x] {loot} Loot tables ~S @decided(${d(29)}) @start(${d(23)}) @done(${d(22)})
- [x] {save} Save and load ~M @decided(${d(26)}) @start(${d(21)}) @done(${d(17)})
- [ ] {boss} First boss ~L @decided(${d(20)}) @start(${d(15)})
  - [x] {boss.phase1} Phase 1 pattern ~M @done(${d(11)})
  - [ ] {boss.phase2} Phase 2 pattern ~M
- [ ] {sfx} Hit sounds ~S @decided(${d(18)}) @start(${d(9)})

## v0.5 — content
- [ ] {biome2} Ice biome ~XL @decided(${d(14)})
- [ ] {shop} Merchant ~M @decided(${d(12)})
- [ ] {daily} Daily run ~L @decided(${d(6)})
- [-] {coop} Local co-op ~XL @cut(${d(10)}) — not for v0.5
`,
  },
  'habit-tracker': {
    roadmap: () => `# ROADMAP · habit-tracker
stage: alpha

## v1
- [x] {auth} Sign-in ~M @decided(${d(33)}) @start(${d(32)}) @done(${d(30)})
- [x] {habits} Habit list ~M @decided(${d(33)}) @start(${d(29)}) @done(${d(26)})
- [x] {streaks} Streak counter ~S @decided(${d(28)}) @start(${d(25)}) @done(${d(25)})
- [ ] {sync} Offline sync ~L @decided(${d(27)}) @start(${d(19)})
  - [x] {sync.pull} Pull ~M @done(${d(13)})
  - [ ] {sync.push} Push ~M
- [ ] {remind} Reminders ~M @decided(${d(24)})
- [ ] {widget} Home screen widget ~M @decided(${d(22)}) @start(${d(16)}) @paused(${d(12)})
- [ ] {stats} Weekly stats ~L @decided(${d(8)})
`,
  },
};

const git = (cwd, args, date) =>
  execFileSync('git', args, {
    cwd,
    stdio: 'pipe',
    env: { ...process.env, GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date, GIT_AUTHOR_NAME: 'demo', GIT_AUTHOR_EMAIL: 'demo@example.com', GIT_COMMITTER_NAME: 'demo', GIT_COMMITTER_EMAIL: 'demo@example.com' },
  });

const repoDirs = {};
for (const [name, p] of Object.entries(projects)) {
  const dir = path.join(out, 'repos', name);
  mkdirSync(path.join(dir, 'src'), { recursive: true });
  repoDirs[name] = dir;
  // Committed "now" so the burn-up is rebuilt from the date tags (history before the first commit comes from tags).
  const now = new Date().toISOString();
  git(dir, ['init', '-q', '-b', 'main'], now);
  writeFileSync(path.join(dir, 'ROADMAP.md'), p.roadmap(0));
  writeFileSync(path.join(dir, 'src', 'main.ts'), '// demo\n');
  git(dir, ['add', '-A'], now);
  git(dir, ['commit', '-q', '-m', 'Initial commit'], now);
}

// Synthetic logs: a few sessions a day, each with responses that touch files in one repo.
const files = { 'pixel-dungeon': ['src/combat.ts', 'src/ai.ts', 'src/boss.ts', 'src/audio.ts'], 'habit-tracker': ['src/sync.ts', 'src/habits.tsx', 'src/widget.tsx'] };
const models = ['claude-opus-5-5', 'claude-opus-5-5', 'claude-sonnet-5-5', 'claude-haiku-5-5'];
let msgNo = 0;
for (let ago = 34; ago >= 0; ago--) {
  const sessions = rnd() < 0.15 ? 0 : 1 + Math.floor(rnd() * 3);
  for (let s = 0; s < sessions; s++) {
    const repo = rnd() < 0.6 ? 'pixel-dungeon' : 'habit-tracker';
    const sessionId = `demo-${ago}-${s}`;
    // Today's sessions end within the last hour, so the 5-hour window card has something to show.
    const start = ago === 0 ? Date.now() - (s + 1) * 2 * 3600000 + 3600000 : today.getTime() - ago * DAY + (9 + s * 4) * 3600000;
    const lines = [];
    const responses = 15 + Math.floor(rnd() * 40);
    lines.push(JSON.stringify({ type: 'user', sessionId, cwd: repoDirs[repo], timestamp: new Date(start).toISOString(), message: { role: 'user', content: 'demo prompt' } }));
    for (let r = 0; r < responses; r++) {
      msgNo++;
      const f = files[repo][Math.floor(rnd() * files[repo].length)];
      lines.push(
        JSON.stringify({
          type: 'assistant',
          sessionId,
          cwd: repoDirs[repo],
          requestId: `req_demo_${msgNo}`,
          timestamp: new Date(start + r * 90000).toISOString(),
          message: {
            id: `msg_demo_${msgNo}`,
            model: models[Math.floor(rnd() * models.length)],
            content: [{ type: 'tool_use', name: 'Edit', input: { file_path: path.join(repoDirs[repo], f) } }],
            usage: {
              input_tokens: 20 + Math.floor(rnd() * 400),
              output_tokens: 200 + Math.floor(rnd() * 1800),
              cache_read_input_tokens: 20000 + Math.floor(rnd() * 60000),
              cache_creation_input_tokens: 1000 + Math.floor(rnd() * 5000),
            },
          },
        }),
      );
    }
    writeFileSync(path.join(logDir, `${sessionId}.jsonl`), lines.join('\n') + '\n');
  }
}

console.log(JSON.stringify({ home, repos: Object.values(repoDirs) }));
