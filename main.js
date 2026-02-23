const path = require('path');
const fs = require('fs');
const { spawn } = require('child_process');
const { app, BrowserWindow, ipcMain, dialog, shell } = require('electron');

/** @type {BrowserWindow | null} */
let mainWindow = null;

/**
 * 向渲染进程发送管道日志事件。
 * @param {'stdout'|'stderr'|'status'} stream
 * @param {string} message
 */
function sendPipelineLog(stream, message) {
  if (!mainWindow || !mainWindow.webContents) return;
  mainWindow.webContents.send('pipeline-log', {
    stream,
    message,
    timestamp: new Date().toISOString()
  });
}

/**
 * 向渲染进程发送管道进度事件。
 * @param {number} value 0-100
 * @param {string} label
 */
function sendPipelineProgress(value, label = '') {
  if (!mainWindow || !mainWindow.webContents) return;
  const safeValue = Number.isFinite(Number(value))
    ? Math.max(0, Math.min(100, Number(value)))
    : 0;
  mainWindow.webContents.send('pipeline-progress', {
    value: safeValue,
    label,
    timestamp: new Date().toISOString()
  });
}

/**
 * 检查运行环境（Python、依赖、基础目录等），返回前端可展示的状态对象。
 * @returns {Promise<{ ok: boolean, errors: string[], warnings: string[], details?: any }>}
 */
async function checkEnvironment() {
  const projectRoot = __dirname;
  const pythonCmd = process.platform === 'win32' ? 'python' : 'python3';

  /** @type {{ ok: boolean, errors: string[], warnings: string[], details: any }} */
  const result = {
    ok: true,
    errors: [],
    warnings: [],
    details: {
      pythonCmd,
      pythonVersion: null
    }
  };

  // 小工具：执行一次 Python 命令，拿到 stdout/stderr
  function runPython(args) {
    return new Promise((resolve, reject) => {
      const child = spawn(pythonCmd, args, {
        cwd: projectRoot,
        shell: false
      });

      let stdout = '';
      let stderr = '';

      child.stdout.on('data', (chunk) => {
        stdout += chunk.toString();
      });
      child.stderr.on('data', (chunk) => {
        stderr += chunk.toString();
      });
      child.on('error', (err) => {
        reject(err);
      });
      child.on('close', (code) => {
        resolve({ code, stdout, stderr });
      });
    });
  }

  // 1. 检查 Python 是否可用
  try {
    const { code, stdout, stderr } = await runPython(['--version']);
    if (code !== 0) {
      result.ok = false;
      result.errors.push(
        `无法执行 Python (${pythonCmd})：退出码 ${code}，信息：${stderr || stdout || '未知错误'}`
      );
      return result;
    }
    result.details.pythonVersion = (stdout || stderr).trim();
  } catch (err) {
    result.ok = false;
    result.errors.push(
      `未检测到可用的 Python 命令 (${pythonCmd})，请确保本机已安装 Python 并加入 PATH。`
    );
    return result;
  }

  // 2. 简单检查必须的 Python 依赖是否已安装
  try {
    const checkScript = [
      'import importlib, importlib.util, sys',
      'pkgs = ["aiohttp", "httpx", "dotenv", "pydantic", "googleapiclient",',
      '        "motor", "yt_dlp", "faster_whisper", "tqdm", "loguru", "tenacity"]',
      'missing = [p for p in pkgs if importlib.util.find_spec(p) is None]',
      'sys.stdout.write("OK" if not missing else "MISSING:" + ",".join(missing))'
    ].join('\n');

    const { code, stdout, stderr } = await runPython(['-c', checkScript]);
    if (code !== 0) {
      result.warnings.push(
        `无法自动检测 Python 依赖（退出码 ${code}）：${stderr || '请手动运行 pip install -r requirements.txt'}`
      );
    } else if (stdout.startsWith('MISSING:')) {
      const missing = stdout.replace('MISSING:', '').split(',').filter(Boolean);
      if (missing.length) {
        result.ok = false;
        result.errors.push(
          `缺少必要的 Python 依赖：${missing.join(
            ', '
          )}，请在项目根目录运行 "pip install -r requirements.txt"。`
        );
        return result;
      }
    }
  } catch (err) {
    result.warnings.push(
      '自动检测 Python 依赖时出错，请在项目根目录手动执行 "pip install -r requirements.txt"。'
    );
  }

  // 3. 检查 main.py 是否存在
  const pythonEntry = path.join(projectRoot, 'main.py');
  if (!fs.existsSync(pythonEntry)) {
    result.ok = false;
    result.errors.push('未找到 main.py，请确认项目根目录下存在 main.py 入口文件。');
    return result;
  }

  // 4. 检查 results 目录是否存在 / 可写
  const resultsDir = path.join(projectRoot, 'results');
  try {
    if (!fs.existsSync(resultsDir)) {
      fs.mkdirSync(resultsDir, { recursive: true });
    }
    fs.accessSync(resultsDir, fs.constants.W_OK);
  } catch {
    result.warnings.push('results 目录不可写，可能导致无法保存分析结果。');
  }

  // 5. 检查 .env 是否存在（可选）
  const envPath = path.join(projectRoot, '.env');
  if (!fs.existsSync(envPath)) {
    result.warnings.push('未检测到 .env 文件，如需配置 API Key，请在项目根目录创建 .env。');
  }

  return result;
}

function createWindow() {
  mainWindow = new BrowserWindow({
    title: '视频分析助手',
    width: 1280,
    height: 800,
    minWidth: 900,
    minHeight: 600,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false
    },
    show: false
  });

  mainWindow.loadFile(path.join(__dirname, 'renderer', 'index.html'));

  mainWindow.once('ready-to-show', () => {
    if (mainWindow) mainWindow.show();
  });

  mainWindow.on('closed', () => {
    mainWindow = null;
  });
}

function runCommandWithCapture(command, args, options = {}) {
  const {
    cwd = __dirname,
    env = process.env,
    onStdout,
    onStderr,
  } = options;

  return new Promise((resolve, reject) => {
    const child = spawn(command, args, {
      cwd,
      env,
      shell: false
    });

    let stdout = '';
    let stderr = '';

    child.stdout.on('data', (chunk) => {
      const text = chunk.toString();
      stdout += text;
      if (typeof onStdout === 'function') onStdout(text);
    });

    child.stderr.on('data', (chunk) => {
      const text = chunk.toString();
      stderr += text;
      if (typeof onStderr === 'function') onStderr(text);
    });

    child.on('error', (err) => reject(err));
    child.on('close', (code) => resolve({ code, stdout, stderr }));
  });
}

async function detectPythonBaseCommand(projectRoot) {
  const candidates = process.platform === 'win32'
    ? [
      { command: 'python', args: ['--version'] },
      { command: 'py', args: ['-3', '--version'] },
    ]
    : [
      { command: 'python3', args: ['--version'] },
      { command: 'python', args: ['--version'] },
    ];

  for (const candidate of candidates) {
    try {
      const result = await runCommandWithCapture(candidate.command, candidate.args, {
        cwd: projectRoot,
      });
      if (result.code === 0) {
        return candidate;
      }
    } catch {
    }
  }

  return null;
}

app.whenReady().then(() => {
  createWindow();

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) {
      createWindow();
    }
  });
});

app.on('window-all-closed', () => {
  // macOS 通常在所有窗口关闭后仍保持应用存活，这里对 Windows/其它平台直接退出
  if (process.platform !== 'darwin') {
    app.quit();
  }
});

// 选择并读取 analysis_data.json
ipcMain.handle('select-analysis-file', async () => {
  const result = await dialog.showOpenDialog(mainWindow, {
    title: '选择分析结果 JSON 文件',
    filters: [{ name: 'JSON Files', extensions: ['json'] }],
    properties: ['openFile']
  });

  if (result.canceled || !result.filePaths || result.filePaths.length === 0) {
    return null;
  }

  const filePath = result.filePaths[0];
  try {
    const raw = await fs.promises.readFile(filePath, 'utf-8');
    const data = JSON.parse(raw);
    return { filePath, data };
  } catch (err) {
    console.error('读取或解析 JSON 失败:', err);
    throw new Error('读取或解析 JSON 失败，请检查文件是否为有效的 analysis_data.json');
  }
});

/**
 * 运行 Python 多关键词分析管道，并在完成后自动读取最新的 analysis_data.json。
 * 返回同 select-analysis-file：{ filePath, data }。
 */
ipcMain.handle('run-pipeline', async (_event, keywordPayload) => {
  if (!mainWindow) {
    throw new Error('主窗口尚未就绪');
  }

  sendPipelineProgress(0, '准备运行');

  const projectRoot = __dirname;
  const pythonEntry = path.join(projectRoot, 'main.py');

  // 优先使用项目内 .venv，避免落到系统/conda Python 导致依赖不一致
  const venvPython =
    process.platform === 'win32'
      ? path.join(projectRoot, '.venv', 'Scripts', 'python.exe')
      : path.join(projectRoot, '.venv', 'bin', 'python');
  const pythonCmd = fs.existsSync(venvPython)
    ? venvPython
    : process.platform === 'win32'
      ? 'python'
      : 'python3';

  return new Promise((resolve, reject) => {
    sendPipelineProgress(8, '准备参数');
    // 使用非 shell 模式，并通过环境变量把关键词配置传给 Python
    const env = { ...process.env };
    if (keywordPayload && typeof keywordPayload === 'object') {
      try {
        env.YT_ANALYZER_KEYWORDS_JSON = JSON.stringify(keywordPayload);
        const maybeApiKey =
          typeof keywordPayload.youtubeApiKey === 'string'
            ? keywordPayload.youtubeApiKey.trim()
            : '';
        if (maybeApiKey) {
          env.YOUTUBE_API_KEY = maybeApiKey;
        }

        const maybeOpenrouterKey =
          typeof keywordPayload.openrouterApiKey === 'string'
            ? keywordPayload.openrouterApiKey.trim()
            : '';
        if (maybeOpenrouterKey) {
          env.OPENROUTER_API_KEY = maybeOpenrouterKey;
          env.ENABLE_LLM = 'true';
        }

        const maybeOpenrouterModel =
          typeof keywordPayload.openrouterModel === 'string'
            ? keywordPayload.openrouterModel.trim()
            : '';
        if (maybeOpenrouterModel) {
          env.OPENROUTER_MODEL = maybeOpenrouterModel;
        }

        const aggregateModels = Array.isArray(keywordPayload.aggregateModels)
          ? keywordPayload.aggregateModels
              .map((item) => (typeof item === 'string' ? item.trim() : ''))
              .filter(Boolean)
          : [];
        if (aggregateModels.length) {
          env.OPENROUTER_AGGREGATE_MODELS = aggregateModels.join(',');
        }

        const maybeWhisperModel =
          typeof keywordPayload.whisperModel === 'string'
            ? keywordPayload.whisperModel.trim()
            : '';
        if (maybeWhisperModel) {
          env.WHISPER_MODEL_SIZE = maybeWhisperModel;
        }
      } catch (e) {
        console.warn('序列化关键词配置失败，将使用默认配置：', e);
      }
    }

    const child = spawn(pythonCmd, [pythonEntry], {
      cwd: projectRoot,
      shell: false,
      env
    });

    sendPipelineLog('status', `启动管道：${pythonCmd} ${pythonEntry}`);
    sendPipelineProgress(15, '管道已启动');

    let stdoutBuf = '';
    let stderrBuf = '';
    let progressValue = 15;

    function updateProgress(nextValue, label) {
      const n = Number(nextValue);
      if (!Number.isFinite(n)) return;
      const safe = Math.max(0, Math.min(100, n));
      if (safe > progressValue) {
        progressValue = safe;
        sendPipelineProgress(progressValue, label);
      }
    }

    function inferProgressFromText(text) {
      if (!text) return;
      const lower = String(text).toLowerCase();
      const stepMatch = lower.match(/step[_\s-]?0?([1-5])/);
      if (stepMatch) {
        const stepNum = Number(stepMatch[1]);
        const stepToProgress = {
          1: 25,
          2: 42,
          3: 60,
          4: 78,
          5: 90
        };
        const mapped = stepToProgress[stepNum];
        if (mapped) {
          updateProgress(mapped, `执行步骤 ${stepNum}/5`);
        }
      }
    }

    child.stdout.on('data', (chunk) => {
      const text = chunk.toString();
      stdoutBuf += text;
      sendPipelineLog('stdout', text);
      inferProgressFromText(text);
    });

    child.stderr.on('data', (chunk) => {
      const text = chunk.toString();
      stderrBuf += text;
      sendPipelineLog('stderr', text);
    });

    child.on('error', (err) => {
      sendPipelineLog('stderr', `启动失败：${err.message}`);
      reject(new Error(`启动 Python 失败：${err.message}`));
    });

    child.on('close', async (code) => {
      sendPipelineLog('status', `管道退出，code=${code}`);
      if (code !== 0) {
        const msg = stderrBuf || `Python 退出码 ${code}`;
        reject(new Error(`管道运行失败：${msg}`));
        return;
      }

      updateProgress(95, '生成结果文件');

      try {
        // 策略：到 results 目录里找到最新的时间戳子目录，然后读 analysis_data.json
        const resultsDir = path.join(projectRoot, 'results');
        const subDirs = await fs.promises.readdir(resultsDir, { withFileTypes: true });
        const candidates = subDirs
          .filter((d) => d.isDirectory())
          .map((d) => d.name);

        if (!candidates.length) {
          throw new Error('未在 results/ 中找到任何分析结果目录。');
        }

        // 按文件夹名（时间戳）排序，取最大
        candidates.sort();
        const latest = candidates[candidates.length - 1];
        const analysisPath = path.join(resultsDir, latest, 'analysis_data.json');

        const raw = await fs.promises.readFile(analysisPath, 'utf-8');
        const data = JSON.parse(raw);

        sendPipelineLog('status', `读取结果成功：${analysisPath}`);
        sendPipelineProgress(100, '完成');

        resolve({ filePath: analysisPath, data });
      } catch (err) {
        sendPipelineLog(
          'stderr',
          `读取 analysis_data.json 失败：${err && err.message ? err.message : String(err)}`
        );
        reject(
          new Error(
            `管道执行成功，但读取 analysis_data.json 失败：${
              err && err.message ? err.message : String(err)
            }`
          )
        );
      }
    });
  });
});

/**
 * 下载单视频音频并生成摘要（yt-dlp + faster-whisper + 可选 LLM）。
 */
ipcMain.handle('download-and-analyze-audio', async (_event, payload) => {
  const projectRoot = __dirname;
  const scriptPath = path.join(projectRoot, 'src', 'pipeline', 'single_audio_analyzer.py');
  sendPipelineProgress(0, '音频任务准备');

  if (!payload || typeof payload !== 'object') {
    throw new Error('参数错误：payload 必须是对象');
  }

  const videoUrl =
    typeof payload.videoUrl === 'string' ? payload.videoUrl.trim() : '';
  const videoId =
    typeof payload.videoId === 'string' ? payload.videoId.trim() : '';
  const title = typeof payload.title === 'string' ? payload.title.trim() : '';
  const channelTitle =
    typeof payload.channelTitle === 'string' ? payload.channelTitle.trim() : '';
  const whisperModel =
    typeof payload.whisperModel === 'string' ? payload.whisperModel.trim() : '';
  const openrouterApiKey =
    typeof payload.openrouterApiKey === 'string' ? payload.openrouterApiKey.trim() : '';
  const openrouterModel =
    typeof payload.openrouterModel === 'string' ? payload.openrouterModel.trim() : '';

  if (!/^https?:\/\//i.test(videoUrl)) {
    throw new Error('videoUrl 无效，必须是 http/https 链接');
  }
  if (!fs.existsSync(scriptPath)) {
    throw new Error(`未找到音频分析脚本：${scriptPath}`);
  }

  const venvPython =
    process.platform === 'win32'
      ? path.join(projectRoot, '.venv', 'Scripts', 'python.exe')
      : path.join(projectRoot, '.venv', 'bin', 'python');
  const pythonCmd = fs.existsSync(venvPython)
    ? venvPython
    : process.platform === 'win32'
      ? 'python'
      : 'python3';

  return new Promise((resolve, reject) => {
    const args = [
      scriptPath,
      '--video-url',
      videoUrl,
      '--project-root',
      projectRoot
    ];
    if (videoId) {
      args.push('--video-id', videoId);
    }
    if (title) {
      args.push('--title', title);
    }
    if (channelTitle) {
      args.push('--channel-title', channelTitle);
    }

    const childEnv = { ...process.env };
    if (whisperModel) {
      childEnv.WHISPER_MODEL_SIZE = whisperModel;
    }
    if (openrouterApiKey) {
      childEnv.OPENROUTER_API_KEY = openrouterApiKey;
      childEnv.ENABLE_LLM = 'true';
    }
    if (openrouterModel) {
      childEnv.OPENROUTER_MODEL = openrouterModel;
    }
    childEnv.PYTHONUTF8 = childEnv.PYTHONUTF8 || '1';
    childEnv.PYTHONIOENCODING = childEnv.PYTHONIOENCODING || 'utf-8';

    const child = spawn(pythonCmd, args, {
      cwd: projectRoot,
      shell: false,
      env: childEnv
    });

    let stdoutBuf = '';
    let stderrBuf = '';
    let progressValue = 10;

    function updateAudioProgress(nextValue, label) {
      const n = Number(nextValue);
      if (!Number.isFinite(n)) return;
      const safe = Math.max(0, Math.min(100, n));
      if (safe > progressValue) {
        progressValue = safe;
        sendPipelineProgress(progressValue, label);
      }
    }

    function inferAudioProgressFromText(text) {
      if (!text) return;
      const lower = String(text).toLowerCase();

      if (
        lower.includes('yt-dlp') ||
        lower.includes('download') ||
        lower.includes('下载')
      ) {
        updateAudioProgress(30, '下载音频中');
      }

      if (
        lower.includes('whisper') ||
        lower.includes('transcrib') ||
        lower.includes('转写') ||
        lower.includes('识别')
      ) {
        updateAudioProgress(60, '语音转写中');
      }

      if (
        lower.includes('summary') ||
        lower.includes('summariz') ||
        lower.includes('摘要') ||
        lower.includes('llm') ||
        lower.includes('openrouter')
      ) {
        updateAudioProgress(82, '生成摘要中');
      }
    }

    sendPipelineLog('status', `开始音频分析：${videoId || videoUrl}`);
    sendPipelineProgress(progressValue, '启动音频分析');

    child.stdout.on('data', (chunk) => {
      const text = chunk.toString();
      stdoutBuf += text;
      sendPipelineLog('stdout', text);
      inferAudioProgressFromText(text);
    });
    child.stderr.on('data', (chunk) => {
      const text = chunk.toString();
      stderrBuf += text;
      sendPipelineLog('stderr', text);
      inferAudioProgressFromText(text);
    });
    child.on('error', (err) => {
      sendPipelineProgress(progressValue, '音频分析失败');
      reject(new Error(`启动音频分析失败：${err.message}`));
    });
    child.on('close', (code) => {
      if (code !== 0) {
        sendPipelineProgress(progressValue, '音频分析失败');
        reject(new Error(stderrBuf || `音频分析失败，退出码 ${code}`));
        return;
      }

      updateAudioProgress(92, '整理分析结果');

      const normalized = stdoutBuf.replace(/\r/g, '\n');
      const lines = normalized
        .split(/\n/)
        .map((line) => line.trim())
        .filter(Boolean);

      const jsonCandidates = [];
      for (const line of lines) {
        const idx = line.indexOf('{');
        if (idx >= 0) {
          jsonCandidates.push(line.slice(idx));
        }
      }

      let idx = normalized.lastIndexOf('{');
      let guard = 0;
      while (idx >= 0 && guard < 2000) {
        jsonCandidates.push(normalized.slice(idx).trim());
        if (idx === 0) {
          break;
        }
        idx = normalized.lastIndexOf('{', idx - 1);
        guard += 1;
      }

      try {
        for (let i = jsonCandidates.length - 1; i >= 0; i -= 1) {
          const candidate = jsonCandidates[i];
          try {
            const parsed = JSON.parse(candidate);
            sendPipelineProgress(100, '音频摘要完成');
            resolve(parsed);
            return;
          } catch {
          }
        }
        throw new Error('stdout 中未找到可解析的 JSON 结果');
      } catch (err) {
        reject(
          new Error(
            `音频分析输出解析失败：${err.message || err}，原始输出：${normalized.trim() || '<empty>'}`
          )
        );
      }
    });
  });
});

/**
 * 启动时环境自检：让前端可以在 UI 中友好提示。
 */
ipcMain.handle('check-environment', async () => {
  try {
    const status = await checkEnvironment();
    return status;
  } catch (err) {
    return {
      ok: false,
      errors: [
        '环境检测过程中发生异常，请查看终端日志。',
        err && err.message ? String(err.message) : String(err)
      ],
      warnings: [],
      details: null
    };
  }
});

/**
 * 一键安装 Python 依赖（优先使用项目内 .venv）。
 */
ipcMain.handle('install-python-dependencies', async () => {
  const projectRoot = __dirname;
  const requirementsPath = path.join(projectRoot, 'requirements.txt');
  const venvPython = process.platform === 'win32'
    ? path.join(projectRoot, '.venv', 'Scripts', 'python.exe')
    : path.join(projectRoot, '.venv', 'bin', 'python');

  if (!fs.existsSync(requirementsPath)) {
    return {
      ok: false,
      error: '未找到 requirements.txt，无法安装依赖。'
    };
  }

  try {
    sendPipelineLog('status', '[依赖安装] 开始准备 Python 环境');

    let pythonExecutable = venvPython;
    if (!fs.existsSync(venvPython)) {
      const base = await detectPythonBaseCommand(projectRoot);
      if (!base) {
        return {
          ok: false,
          error: '未检测到可用 Python。请先安装 Python 并加入 PATH。'
        };
      }

      sendPipelineLog('status', `[依赖安装] 创建虚拟环境 .venv（${base.command}）`);
      const createVenv = await runCommandWithCapture(
        base.command,
        [...base.args.slice(0, -1), '-m', 'venv', '.venv'],
        {
          cwd: projectRoot,
          onStdout: (text) => sendPipelineLog('stdout', text),
          onStderr: (text) => sendPipelineLog('stderr', text),
        }
      );

      if (createVenv.code !== 0 || !fs.existsSync(venvPython)) {
        return {
          ok: false,
          error: createVenv.stderr || '创建 .venv 失败。'
        };
      }
      pythonExecutable = venvPython;
    }

    sendPipelineLog('status', '[依赖安装] 升级 pip');
    await runCommandWithCapture(
      pythonExecutable,
      ['-m', 'pip', 'install', '--upgrade', 'pip'],
      {
        cwd: projectRoot,
        onStdout: (text) => sendPipelineLog('stdout', text),
        onStderr: (text) => sendPipelineLog('stderr', text),
      }
    );

    sendPipelineLog('status', '[依赖安装] 安装 requirements.txt');
    const installResult = await runCommandWithCapture(
      pythonExecutable,
      ['-m', 'pip', 'install', '-r', requirementsPath],
      {
        cwd: projectRoot,
        onStdout: (text) => sendPipelineLog('stdout', text),
        onStderr: (text) => sendPipelineLog('stderr', text),
      }
    );

    if (installResult.code !== 0) {
      return {
        ok: false,
        error: installResult.stderr || 'pip install 执行失败'
      };
    }

    sendPipelineLog('status', '[依赖安装] 完成');
    return {
      ok: true,
      pythonExecutable,
    };
  } catch (err) {
    return {
      ok: false,
      error: err && err.message ? String(err.message) : '未知错误'
    };
  }
});

/**
 * 在系统默认浏览器中打开外部链接。
 */
ipcMain.handle('open-external-url', async (_event, url) => {
  if (typeof url !== 'string') {
    return { ok: false, error: 'URL 参数类型错误' };
  }

  const normalized = url.trim();
  if (!/^https?:\/\//i.test(normalized)) {
    return { ok: false, error: '仅允许 http/https 链接' };
  }

  try {
    await shell.openExternal(normalized);
    return { ok: true };
  } catch (err) {
    return {
      ok: false,
      error: err && err.message ? String(err.message) : '打开链接失败'
    };
  }
});

/**
 * 测试 OpenRouter 模型连通性。
 */
ipcMain.handle('test-llm-connectivity', async (_event, payload) => {
  const rawApiKey = typeof payload?.apiKey === 'string' ? payload.apiKey.trim() : '';
  const envApiKey = typeof process.env.OPENROUTER_API_KEY === 'string'
    ? process.env.OPENROUTER_API_KEY.trim()
    : '';
  const apiKey = rawApiKey || envApiKey;
  const model = typeof payload?.model === 'string' ? payload.model.trim() : '';

  if (!apiKey) {
    return { ok: false, error: '缺少 OpenRouter API Key（前端未输入且 .env 未配置）' };
  }
  if (!model) {
    return { ok: false, error: '缺少模型名' };
  }

  const normalizedApiKey = apiKey.replace(/^Bearer\s+/i, '').trim();
  let endpoint = 'https://openrouter.ai/api/v1/chat/completions';
  let resolvedModel = model;

  if (/^sk-or-/i.test(normalizedApiKey)) {
    endpoint = 'https://openrouter.ai/api/v1/chat/completions';
  } else if (/deepseek/i.test(model) || /^sk-/i.test(normalizedApiKey)) {
    endpoint = 'https://api.deepseek.com/chat/completions';
    if (/^deepseek\//i.test(resolvedModel)) {
      resolvedModel = resolvedModel.split('/')[1] || 'deepseek-chat';
    }
  } else {
    return {
      ok: false,
      model,
      error: '无法识别 API 提供方：OpenRouter 用 sk-or-，DeepSeek 常见为 sk-'
    };
  }

  const started = Date.now();
  try {
    const body = {
      model: resolvedModel,
      messages: [{ role: 'user', content: 'Reply with "pong" only.' }],
      temperature: 0,
      max_tokens: 8
    };

    const response = await fetch(endpoint, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${normalizedApiKey}`,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify(body)
    });

    const latencyMs = Date.now() - started;
    if (!response.ok) {
      let details = '';
      try {
        details = await response.text();
      } catch {
      }
      return {
        ok: false,
        model,
        provider: endpoint.includes('deepseek') ? 'deepseek' : 'openrouter',
        latencyMs,
        error: `HTTP ${response.status}${details ? `: ${details.slice(0, 240)}` : ''}`
      };
    }

    const data = await response.json();
    const content =
      data?.choices && data.choices[0]?.message && typeof data.choices[0].message.content === 'string'
        ? data.choices[0].message.content.trim()
        : '';

    return {
      ok: true,
      model,
      resolvedModel,
      provider: endpoint.includes('deepseek') ? 'deepseek' : 'openrouter',
      latencyMs,
      contentPreview: content.slice(0, 80)
    };
  } catch (err) {
    return {
      ok: false,
      model,
      latencyMs: Date.now() - started,
      error: err && err.message ? String(err.message) : '请求异常'
    };
  }
});

