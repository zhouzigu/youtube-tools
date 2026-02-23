const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');

const projectRoot = path.resolve(__dirname, '..');
const npmCmd = process.platform === 'win32' ? 'npm.cmd' : 'npm';
const venvPython = process.platform === 'win32'
  ? path.join(projectRoot, '.venv', 'Scripts', 'python.exe')
  : path.join(projectRoot, '.venv', 'bin', 'python');

function run(command, args, options = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, {
      cwd: projectRoot,
      stdio: options.stdio || 'inherit',
      shell: false,
      env: process.env,
    });

    child.on('error', reject);
    child.on('close', (code) => resolve(code));
  });
}

async function canRun(command, args) {
  const code = await run(command, args, { stdio: 'ignore' }).catch(() => -1);
  return code === 0;
}

async function detectBasePython() {
  const candidates = process.platform === 'win32'
    ? [
      { command: 'python', prefixArgs: [] },
      { command: 'py', prefixArgs: ['-3'] },
    ]
    : [
      { command: 'python3', prefixArgs: [] },
      { command: 'python', prefixArgs: [] },
    ];

  for (const candidate of candidates) {
    const ok = await canRun(candidate.command, [...candidate.prefixArgs, '--version']);
    if (ok) return candidate;
  }

  return null;
}

async function ensureNodeDependencies() {
  if (process.env.ONECLICK_SKIP_NODE_INSTALL === '1') {
    return;
  }

  const nodeModulesPath = path.join(projectRoot, 'node_modules');
  if (!fs.existsSync(nodeModulesPath)) {
    const code = await run(npmCmd, ['install']);
    if (code !== 0) {
      throw new Error('安装 Node 依赖失败，请检查 npm 网络或源配置。');
    }
  }
}

async function ensurePythonEnvironment() {
  if (!fs.existsSync(venvPython)) {
    const basePython = await detectBasePython();
    if (!basePython) {
      throw new Error('未检测到 Python，请先安装 Python 3 并加入 PATH。');
    }

    const createVenvCode = await run(basePython.command, [
      ...basePython.prefixArgs,
      '-m',
      'venv',
      '.venv',
    ]);

    if (createVenvCode !== 0 || !fs.existsSync(venvPython)) {
      throw new Error('创建 .venv 失败，请检查 Python 安装是否完整。');
    }
  }

  const upgradePipCode = await run(venvPython, ['-m', 'pip', 'install', '--upgrade', 'pip']);
  if (upgradePipCode !== 0) {
    throw new Error('升级 pip 失败。');
  }

  const requirementsPath = path.join(projectRoot, 'requirements.txt');
  if (!fs.existsSync(requirementsPath)) {
    throw new Error('未找到 requirements.txt。');
  }

  const installReqCode = await run(venvPython, ['-m', 'pip', 'install', '-r', 'requirements.txt']);
  if (installReqCode !== 0) {
    throw new Error('安装 Python 依赖失败，请检查网络或镜像源。');
  }
}

async function startApp() {
  const code = await run(npmCmd, ['start']);
  if (code !== 0) {
    throw new Error(`启动应用失败，退出码：${code}`);
  }
}

async function main() {
  try {
    console.log('==> 检查 Node 依赖');
    await ensureNodeDependencies();

    console.log('==> 准备 Python 环境');
    await ensurePythonEnvironment();

    console.log('==> 启动 Electron 应用');
    await startApp();
  } catch (error) {
    console.error(`\n[oneclick] ${error.message}`);
    process.exit(1);
  }
}

main();
