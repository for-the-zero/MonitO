// 把 KV 重置为默认值（默认本地；加 --remote 重置远程）
import { spawnSync } from 'node:child_process';
import { writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { kvSchema } from './src/utils/zod-schemas.ts';

const defaults = kvSchema.parse({
    auths: {},
    syncurrent: [],
    syncurrent_anonymized: [],
    activityard_common_items: [],
    activityard_special_items: [],
    max_syncurrent: 20,
    max_activityard: 20,
    ai_prompt_short: '',
    ai_prompt_long: '',
    ai_models: [],
});

const file = join(tmpdir(), 'monito-kv-defaults.json');
writeFileSync(
    file,
    JSON.stringify(Object.entries(defaults).map(([key, value]) => ({ key, value: JSON.stringify(value) }))),
);
const r = spawnSync(
    'npx',
    ['wrangler', 'kv', 'bulk', 'put', file, '--binding', 'MONITO_KV', process.argv.includes('--remote') ? '--remote' : '--local'],
    { stdio: 'inherit', shell: true },
);
rmSync(file);
process.exit(r.status ?? 1);