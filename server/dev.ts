// 一条命令同时起 worker + 本地 TG 转发器；任一退出则全停
import { spawn } from 'node:child_process';

const cmds = [
    ['bunx', ['wrangler', 'dev']],
    ['bun', ['dev-tg-proxy.ts']],
] as const;

const procs = cmds.map(([cmd, args]) => spawn(cmd, [...args], {
    stdio: 'inherit',
    shell: process.platform === 'win32',
}));

let exiting = false;
for (const p of procs) p.on('exit', (code) => {
    if (exiting) return;
    exiting = true;
    for (const q of procs) if (q !== p) q.kill();
    process.exit(code ?? 1);
});
