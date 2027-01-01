// 一条命令同时起 worker + 本地转发器；任一退出则全停
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';

const cmds = [
    ['bunx', ['wrangler', 'dev']],
    ['bun', ['dev-server-proxy.ts']],
] as const;

const procs = cmds.map(([cmd, args]) => spawn(cmd, [...args], {
    stdio: 'inherit',
    shell: process.platform === 'win32',
}));

const killTree = (p: ChildProcess) => {
    if (p.pid === undefined) return;
    if (process.platform === 'win32') spawnSync('taskkill', ['/pid', String(p.pid), '/T', '/F']);
    else p.kill('SIGTERM');
};

let exiting = false;
const stopAll = () => {
    if (exiting) return;
    exiting = true;
    for (const p of procs) killTree(p);
};
for (const p of procs) p.on('exit', (code) => {
    stopAll();
    process.exit(code ?? 1);
});
process.on('SIGINT', () => {
    stopAll();
    process.exit(130);
});
