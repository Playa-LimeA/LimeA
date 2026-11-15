import { SandboxManager } from '@anthropic-ai/sandbox-runtime';

// Linux 域名代理辅助进程：每次执行一个，运行在独立的 PID 命名空间里（docs/commands/sandbox-linux-network-design.md §6）。
// 只取上游的网络部分：文件策略关闭，LimeA 不调用上游的 bwrap 包装。

async function main() {
  const [domainsJson, socat, bwrap, ripgrep] = process.argv.slice(2);
  const domains: unknown = JSON.parse(domainsJson ?? 'null');
  if (
    !Array.isArray(domains) ||
    !domains.every((item) => typeof item === 'string') ||
    !socat?.startsWith('/') ||
    !bwrap?.startsWith('/') ||
    !ripgrep?.startsWith('/')
  )
    throw new Error('invalid-arguments');
  let stopping = false;
  const stop = () => {
    if (stopping) return;
    stopping = true;
    void SandboxManager.reset()
      .catch(() => {})
      .finally(() => process.exit(0));
  };
  // 父进程关闭标准输入即停止；先注册，避免初始化期间的停止请求丢失。
  process.stdin.on('end', stop);
  process.stdin.on('close', stop);
  process.stdin.resume();
  process.on('SIGTERM', stop);
  await SandboxManager.initialize({
    filesystem: { disabled: true, denyRead: [], allowWrite: [], denyWrite: [] },
    network: { allowedDomains: domains as string[], deniedDomains: [], strictAllowlist: true },
    socatPath: socat,
    bwrapPath: bwrap,
    // 上游只在自己的文件策略中使用 ripgrep；检查指向项目内置的已校验程序。
    ripgrep: { command: ripgrep },
  });
  if (stopping) return;
  const socket = SandboxManager.getLinuxHttpSocketPath();
  const token = SandboxManager.getProxyAuthToken();
  if (!socket || !token) throw new Error('proxy-unavailable');
  process.stdout.write(JSON.stringify({ socket, token }) + '\n');
}

void main().catch(() => {
  // 不复制上游异常正文，避免带出令牌。
  process.stderr.write('[LimeA proxy] PROXY_FAILED\n');
  void SandboxManager.reset()
    .catch(() => {})
    .finally(() => process.exit(125));
});
