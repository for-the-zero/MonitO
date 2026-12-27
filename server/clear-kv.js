// 把 KV 重置为 default-kv.json 的内容（默认本地；加 --remote 重置远程）
import { spawnSync } from 'node:child_process';
import { readFileSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { kvSchema } from './src/utils/zod-schemas.ts';

const defaults = kvSchema.parse(JSON.parse(readFileSync(new URL('./default-kv.json', import.meta.url), 'utf8')));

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