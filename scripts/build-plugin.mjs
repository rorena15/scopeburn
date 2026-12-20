// Renders the Claude Code plugin from skill/SKILL.md, with the skill calling the published CLI via npx.
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';

const pkg = JSON.parse(readFileSync('package.json', 'utf8'));
const skill = readFileSync('skill/SKILL.md', 'utf8').replaceAll('{{CMD}}', 'npx -y scopeburn@latest');
mkdirSync('plugin/.claude-plugin', { recursive: true });
mkdirSync('plugin/skills/scopeburn', { recursive: true });
writeFileSync('plugin/skills/scopeburn/SKILL.md', skill);
// The prompt hook runs on every message, so it calls a bundled copy of the CLI rather than npx (too slow per prompt).
mkdirSync('plugin/bin', { recursive: true });
copyFileSync('dist/scopeburn.js', 'plugin/bin/scopeburn.js');
mkdirSync('plugin/hooks', { recursive: true });
writeFileSync(
  'plugin/hooks/hooks.json',
  `${JSON.stringify({ hooks: { UserPromptSubmit: [{ hooks: [{ type: 'command', command: 'node "${CLAUDE_PLUGIN_ROOT}/bin/scopeburn.js" hook prompt', timeout: 5 }] }] } }, null, 2)}\n`,
);
writeFileSync(
  'plugin/.claude-plugin/plugin.json',
  `${JSON.stringify({ name: 'scopeburn', version: pkg.version, description: pkg.description, author: { name: pkg.author }, homepage: 'https://github.com/rorena15/scopeburn', license: pkg.license }, null, 2)}\n`,
);
// Marketplace at the repo root, so `/plugin marketplace add rorena15/scopeburn` finds the plugin.
mkdirSync('.claude-plugin', { recursive: true });
writeFileSync(
  '.claude-plugin/marketplace.json',
  `${JSON.stringify(
    {
      $schema: 'https://anthropic.com/claude-code/marketplace.schema.json',
      name: 'scopeburn',
      description: 'Roadmap burn-up meets Claude Code spend',
      owner: { name: pkg.author },
      plugins: [
        {
          name: 'scopeburn',
          description: pkg.description,
          version: pkg.version,
          source: './plugin',
          category: 'productivity',
          homepage: 'https://github.com/rorena15/scopeburn',
        },
      ],
    },
    null,
    2,
  )}\n`,
);
console.log('plugin/ and .claude-plugin/marketplace.json rendered');
