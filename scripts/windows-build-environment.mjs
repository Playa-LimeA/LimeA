import { access, readdir } from 'node:fs/promises';
import { join } from 'node:path';
const exists = (path) =>
  access(path).then(
    () => true,
    () => false,
  );
export async function windowsBuildEnvironment() {
  const env = { ...process.env };
  if (!env.VCToolsInstallDir) {
    const base = join(
      env['ProgramFiles(x86)'] ?? 'C:/Program Files (x86)',
      'Microsoft Visual Studio',
    );
    const candidates = [];
    for (const year of ['2026', '2022', '2019'])
      for (const edition of ['BuildTools', 'Community', 'Professional', 'Enterprise']) {
        const tools = join(base, year, edition, 'VC/Tools/MSVC');
        if (await exists(tools))
          for (const version of (await readdir(tools)).sort().reverse())
            candidates.push(join(tools, version));
      }
    env.VCToolsInstallDir = candidates[0];
  }
  const vc = env.VCToolsInstallDir;
  const kit =
    env.WindowsSdkDir ??
    join(env['ProgramFiles(x86)'] ?? 'C:/Program Files (x86)', 'Windows Kits/10');
  if (!vc || !(await exists(join(vc, 'bin/Hostx64/x64/cl.exe'))))
    throw new Error('MXC needs Visual Studio C++ Build Tools; see docs/commands/sandbox.md');
  const version =
    env.WindowsSDKVersion?.replace(/[\\/]$/, '') ??
    (await readdir(join(kit, 'Lib')))
      .filter((name) => /^10\./.test(name))
      .sort()
      .reverse()[0];
  if (!version) throw new Error('Windows SDK not found');
  const pathValue = process.env.PATH ?? '';
  for (const key of Object.keys(env)) if (key.toUpperCase() === 'PATH') delete env[key];
  env.PATH = [join(vc, 'bin/Hostx64/x64'), join(kit, 'bin', version, 'x64'), pathValue].join(';');
  env.LIB = [
    join(vc, 'lib/x64'),
    join(kit, 'Lib', version, 'ucrt/x64'),
    join(kit, 'Lib', version, 'um/x64'),
  ].join(';');
  env.INCLUDE = [
    join(vc, 'include'),
    ...['ucrt', 'shared', 'um'].map((part) => join(kit, 'Include', version, part)),
  ].join(';');
  env.CC = join(vc, 'bin/Hostx64/x64/cl.exe');
  env.CARGO_TARGET_X86_64_PC_WINDOWS_MSVC_LINKER = join(vc, 'bin/Hostx64/x64/link.exe');
  return env;
}
