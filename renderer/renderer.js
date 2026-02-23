// 渲染进程脚本：负责把 analysis_data.json 渲染到界面

const state = {
  /** @type {any | null} */
  data: null,
  /** @type {string | null} */
  filePath: null,
  /** @type {string | null} */
  activeKeyword: null,
  /** @type {Record<string, {summary: string, audioPath?: string, transcriptPath?: string, whisperModel?: string, llmUsed?: boolean}>} */
  audioAnalysisByVideoId: {}
};

const openFileBtn = document.getElementById('openFileBtn');
const checkPythonEnvBtn = document.getElementById('checkPythonEnvBtn');
const installPythonDepsBtn = document.getElementById('installPythonDepsBtn');
const testModelBtn = document.getElementById('testModelBtn');
const runPipelineBtn = document.getElementById('runPipelineBtn');
const fileLabel = document.getElementById('fileLabel');
const platformSelect = document.getElementById('platformSelect');
const mainKeywordInput = document.getElementById('mainKeywordInput');
const timeRangeSelect = document.getElementById('timeRangeSelect');
const sortOrderSelect = document.getElementById('sortOrderSelect');
const mainMaxResultsInput = document.getElementById('mainMaxResultsInput');
const competitorMaxResultsInput = document.getElementById('competitorMaxResultsInput');
const minDurationInput = document.getElementById('minDurationInput');
const maxDurationInput = document.getElementById('maxDurationInput');
const competitorKeywordsInput = document.getElementById('competitorKeywordsInput');
const youtubeApiKeyInput = document.getElementById('youtubeApiKeyInput');
const toggleApiKeyBtn = document.getElementById('toggleApiKeyBtn');
const whisperModelSelect = document.getElementById('whisperModelSelect');
const llmModelSelect = document.getElementById('llmModelSelect');
const aggregateModelsInput = document.getElementById('aggregateModelsInput');
const openrouterApiKeyInput = document.getElementById('openrouterApiKeyInput');
const toggleOpenrouterKeyBtn = document.getElementById('toggleOpenrouterKeyBtn');
const runState = document.getElementById('runState');
const pipelineProgressWrap = document.getElementById('pipelineProgressWrap');
const pipelineProgressLabel = document.getElementById('pipelineProgressLabel');
const pipelineProgressPercent = document.getElementById('pipelineProgressPercent');
const pipelineProgressBar = document.getElementById('pipelineProgressBar');
const metaBadge = document.getElementById('metaBadge');
const metaBadgeText = document.getElementById('metaBadgeText');
const metaGrid = document.getElementById('metaGrid');
const metaSection = document.getElementById('metaSection');
const metaStats = document.getElementById('metaStats');
const leftEmpty = document.getElementById('leftEmpty');
const keywordList = document.getElementById('keywordList');
const keywordPanelTitle = document.getElementById('keywordPanelTitle');
const insightsGrid = document.getElementById('insightsGrid');
const insightEmpty = document.getElementById('insightEmpty');
const videoEmpty = document.getElementById('videoEmpty');
const videoTableWrapper = document.getElementById('videoTableWrapper');
const videoTableBody = document.getElementById('videoTableBody');
const videoCountPill = document.getElementById('videoCountPill');
const videoSummaryEmpty = document.getElementById('videoSummaryEmpty');
const videoSummaryContent = document.getElementById('videoSummaryContent');
const videoSummaryTitle = document.getElementById('videoSummaryTitle');
const videoSummaryMeta = document.getElementById('videoSummaryMeta');
const videoSummaryBody = document.getElementById('videoSummaryBody');
const pipelineLogConsole = document.getElementById('pipelineLogConsole');
const clearLogBtn = document.getElementById('clearLogBtn');
const logCountBadge = document.getElementById('logCountBadge');

let unsubscribePipelineLog = null;
let unsubscribePipelineProgress = null;

function updatePlatformDependentUi() {
  const platform = (platformSelect?.value || 'youtube').trim().toLowerCase();
  const youtubeKeyWrap = youtubeApiKeyInput?.closest('.api-key-wrap');
  const isYoutube = platform === 'youtube';
  if (youtubeKeyWrap) {
    youtubeKeyWrap.hidden = !isYoutube;
  }
  if (youtubeApiKeyInput) {
    youtubeApiKeyInput.disabled = !isYoutube;
  }
  if (toggleApiKeyBtn) {
    toggleApiKeyBtn.disabled = !isYoutube;
  }

  const platformName = isYoutube ? 'YouTube' : 'Bilibili';
  if (mainKeywordInput) {
    mainKeywordInput.placeholder = `主关键词（必填，当前源：${platformName}）`;
  }
  if (fileLabel && (!state.filePath || fileLabel.textContent.includes('当前抓取源：'))) {
    fileLabel.textContent = `当前抓取源：${platformName}`;
  }
}

// 启动时进行一次环境自检，给用户一个直观的状态提示
async function initEnvironmentCheck() {
  if (!window.ytAnalyzer || !window.ytAnalyzer.checkEnvironment) return;

  try {
    const status = await window.ytAnalyzer.checkEnvironment();
    if (!status) return;

    // 如果环境不 OK，则在顶部显示错误并禁用「一键运行管道」按钮
    if (!status.ok) {
      const msg =
        (status.errors && status.errors.length
          ? status.errors.join('；')
          : '运行环境检测失败，请检查 Python 与依赖安装情况。') + '（仍可手动打开已有 analysis_data.json）';

      fileLabel.textContent = msg;
      runPipelineBtn.disabled = true;
      return;
    }

    // 环境 OK，如果有 warning，就在顶部轻微提示；否则保持原来的文案
    if (status.warnings && status.warnings.length) {
      const parts = [];
      if (status.details && status.details.pythonVersion) {
        parts.push(`环境正常 · ${status.details.pythonVersion}`);
      } else {
        parts.push('环境正常');
      }
      parts.push(...status.warnings);
      fileLabel.textContent = parts.join(' · ');
    }
  } catch (err) {
    console.error('环境检测失败', err);
    // 出现异常时不打断正常使用，只在控制台记录
  }
}

openFileBtn.addEventListener('click', async () => {
  try {
    fileLabel.textContent = '正在读取 analysis_data.json...';
    const result = await window.ytAnalyzer.selectAnalysisFile();
    if (!result) {
      // 用户取消
      if (!state.filePath) {
        fileLabel.textContent = '尚未选择 / 生成 analysis_data.json';
      } else {
        fileLabel.textContent = state.filePath;
      }
      return;
    }

    applyNewAnalysisResult(result);
    setRunState('success', '状态：已加载报告');
  } catch (err) {
    console.error(err);
    fileLabel.textContent = '读取失败：' + (err && err.message ? err.message : '未知错误');
    setRunState('failed', '状态：读取失败');
  }
});

if (checkPythonEnvBtn) {
  checkPythonEnvBtn.addEventListener('click', async () => {
    if (!window.ytAnalyzer || !window.ytAnalyzer.checkEnvironment) {
      appendPipelineLog('stderr', '[环境检测] 当前版本未暴露 checkEnvironment 接口');
      return;
    }

    const oldText = checkPythonEnvBtn.textContent;
    checkPythonEnvBtn.disabled = true;
    checkPythonEnvBtn.textContent = '检测中...';
    appendPipelineLog('status', '[环境检测] 开始检查 Python 环境');

    try {
      const status = await window.ytAnalyzer.checkEnvironment();
      if (status && status.ok) {
        const pyVer = status.details?.pythonVersion || 'Python 可用';
        const warningText = status.warnings?.length ? `（警告 ${status.warnings.length} 条）` : '';
        fileLabel.textContent = `环境检测通过：${pyVer}${warningText}`;
        appendPipelineLog('status', `[环境检测] 通过：${pyVer}`);
        if (status.warnings && status.warnings.length) {
          appendPipelineLog('stderr', `[环境检测] 警告：${status.warnings.join('；')}`);
        }
      } else {
        const errMsg = status?.errors?.length ? status.errors.join('；') : '环境检测失败';
        fileLabel.textContent = `环境检测失败：${errMsg}`;
        appendPipelineLog('stderr', `[环境检测] 失败：${errMsg}`);
      }
    } catch (err) {
      const msg = err && err.message ? err.message : '未知错误';
      fileLabel.textContent = `环境检测异常：${msg}`;
      appendPipelineLog('stderr', `[环境检测] 异常：${msg}`);
    } finally {
      checkPythonEnvBtn.disabled = false;
      checkPythonEnvBtn.textContent = oldText || '检查 Python 环境';
    }
  });
}

if (installPythonDepsBtn) {
  installPythonDepsBtn.addEventListener('click', async () => {
    if (!window.ytAnalyzer || !window.ytAnalyzer.installPythonDependencies) {
      appendPipelineLog('stderr', '[依赖安装] 当前版本未暴露 installPythonDependencies 接口');
      return;
    }

    const oldText = installPythonDepsBtn.textContent;
    installPythonDepsBtn.disabled = true;
    if (runPipelineBtn) runPipelineBtn.disabled = true;
    installPythonDepsBtn.textContent = '安装中...';
    appendPipelineLog('status', '[依赖安装] 开始安装 Python 依赖');

    try {
      const result = await window.ytAnalyzer.installPythonDependencies();
      if (result && result.ok) {
        fileLabel.textContent = `依赖安装完成：${result.pythonExecutable || 'Python 已就绪'}`;
        appendPipelineLog('status', `[依赖安装] 完成：${result.pythonExecutable || ''}`);
      } else {
        const errMsg = (result && result.error) || '安装失败';
        fileLabel.textContent = `依赖安装失败：${errMsg}`;
        appendPipelineLog('stderr', `[依赖安装] 失败：${errMsg}`);
      }
    } catch (err) {
      const msg = err && err.message ? err.message : '未知错误';
      fileLabel.textContent = `依赖安装异常：${msg}`;
      appendPipelineLog('stderr', `[依赖安装] 异常：${msg}`);
    } finally {
      installPythonDepsBtn.disabled = false;
      if (runPipelineBtn) runPipelineBtn.disabled = false;
      installPythonDepsBtn.textContent = oldText || '一键安装 Python 依赖';
    }
  });
}

runPipelineBtn.addEventListener('click', async () => {
  let runSucceeded = false;
  try {
    const mainKeyword = (mainKeywordInput.value || '').trim();
    const platform = (platformSelect?.value || 'youtube').trim().toLowerCase();
    const timeRange = (timeRangeSelect && timeRangeSelect.value) || '1w';
    const sortOrder = (sortOrderSelect?.value || 'viewCount').trim() || 'viewCount';
    const competitorRaw = (competitorKeywordsInput.value || '').trim();
    const mainMaxResults = Math.max(1, Math.min(50, Number(mainMaxResultsInput?.value || 5) || 5));
    const competitorMaxResults = Math.max(1, Math.min(50, Number(competitorMaxResultsInput?.value || 5) || 5));
    const minDurationSeconds = Math.max(0, Number(minDurationInput?.value || 0) || 0);
    const maxDurationRaw = Math.max(0, Number(maxDurationInput?.value || 0) || 0);
    const maxDurationSeconds = maxDurationRaw > 0 ? maxDurationRaw : null;
    const youtubeApiKey = (youtubeApiKeyInput?.value || '').trim();
    const whisperModel = (whisperModelSelect?.value || '').trim();
    const llmModel = (llmModelSelect?.value || '').trim();
    const aggregateModelsRaw = (aggregateModelsInput?.value || '').trim();
    const openrouterApiKey = (openrouterApiKeyInput?.value || '').trim();

    if (!mainKeyword) {
      fileLabel.textContent = '请先输入主关键词再运行管道。';
      return;
    }

    const competitorKeywords = competitorRaw
      ? competitorRaw
          .split(/[，,]/)
          .map((s) => s.trim())
          .filter(Boolean)
      : [];

    runPipelineBtn.disabled = true;
    openFileBtn.disabled = true;
    runPipelineBtn.textContent = '分析中，请稍候...';
    fileLabel.textContent = `正在为「${mainKeyword}」运行 Python 管道并生成 analysis_data.json...`;
    setRunState('running', '状态：运行中');
    setPipelineProgress(0, '准备运行');
    appendPipelineLog('status', `开始运行：主关键词=${mainKeyword}`);

    if (youtubeApiKeyInput || mainKeywordInput || competitorKeywordsInput) {
      try {
        localStorage.setItem('ytAnalyzer.youtubeApiKey', youtubeApiKey);
        localStorage.setItem('ytAnalyzer.mainKeyword', mainKeyword);
        localStorage.setItem('ytAnalyzer.platform', platform);
        localStorage.setItem('ytAnalyzer.timeRange', timeRange);
        localStorage.setItem('ytAnalyzer.sortOrder', sortOrder);
        localStorage.setItem('ytAnalyzer.mainMaxResults', String(mainMaxResults));
        localStorage.setItem('ytAnalyzer.competitorMaxResults', String(competitorMaxResults));
        localStorage.setItem('ytAnalyzer.minDurationSeconds', String(minDurationSeconds));
        localStorage.setItem('ytAnalyzer.maxDurationSeconds', String(maxDurationRaw));
        localStorage.setItem('ytAnalyzer.competitorKeywords', competitorRaw);
        localStorage.setItem('ytAnalyzer.openrouterApiKey', openrouterApiKey);
        localStorage.setItem('ytAnalyzer.whisperModel', whisperModel);
        localStorage.setItem('ytAnalyzer.llmModel', llmModel);
        localStorage.setItem('ytAnalyzer.aggregateModels', aggregateModelsRaw);
      } catch {
      }
    }

    const result = await window.ytAnalyzer.runPipeline({
      mainKeyword,
      platform,
      timeRange,
      sortOrder,
      mainMaxResults,
      competitorMaxResults,
      minDurationSeconds,
      maxDurationSeconds,
      competitorKeywords,
      youtubeApiKey,
      whisperModel,
      openrouterApiKey,
      openrouterModel: llmModel,
      aggregateModels: aggregateModelsRaw
        ? aggregateModelsRaw
            .split(/[，,]/)
            .map((s) => s.trim())
            .filter(Boolean)
        : []
    });

    applyNewAnalysisResult(result);
    runSucceeded = true;
    setPipelineProgress(100, '完成');
    setRunState('success', '状态：运行成功');
  } catch (err) {
    console.error(err);
    appendPipelineLog('stderr', err && err.message ? err.message : '未知错误');
    fileLabel.textContent =
      '管道运行失败：' + (err && err.message ? err.message : '未知错误，请查看终端日志');
    setPipelineProgress(null, '运行失败');
    setRunState('failed', '状态：运行失败');
  } finally {
    runPipelineBtn.disabled = false;
    openFileBtn.disabled = false;
    runPipelineBtn.textContent = '开始抓取并分析';
    if (!runSucceeded && runState && !runState.classList.contains('failed')) {
      setRunState('idle', '状态：空闲');
    }
  }
});

if (testModelBtn) {
  testModelBtn.addEventListener('click', async () => {
    if (!window.ytAnalyzer || !window.ytAnalyzer.testLlmConnectivity) {
      appendPipelineLog('stderr', '[模型测试] 当前版本未暴露 testLlmConnectivity 接口');
      return;
    }

    const model = (llmModelSelect?.value || '').trim();
    const apiKey = (openrouterApiKeyInput?.value || '').trim();
    if (!model) {
      fileLabel.textContent = '请先选择一个 LLM 模型。';
      return;
    }

    const oldText = testModelBtn.textContent;
    testModelBtn.disabled = true;
    testModelBtn.textContent = '测试中...';
    appendPipelineLog('status', `[模型测试] 开始测试 ${model}`);

    try {
      const result = await window.ytAnalyzer.testLlmConnectivity({
        apiKey,
        model
      });

      if (result && result.ok) {
        appendPipelineLog(
          'status',
          `[模型测试] 成功 ${result.model} · ${result.latencyMs}ms`
        );
        fileLabel.textContent = `模型连通正常：${result.model}（${result.latencyMs}ms）`;
      } else {
        const errMsg = (result && result.error) || '未知错误';
        appendPipelineLog('stderr', `[模型测试] 失败 ${model}：${errMsg}`);
        fileLabel.textContent = `模型连通失败：${errMsg}`;
      }
    } catch (err) {
      const errMsg = err && err.message ? err.message : '未知错误';
      appendPipelineLog('stderr', `[模型测试] 异常 ${model}：${errMsg}`);
      fileLabel.textContent = `模型测试异常：${errMsg}`;
    } finally {
      testModelBtn.disabled = false;
      testModelBtn.textContent = oldText || '测试 AI 连接';
    }
  });
}

if (clearLogBtn) {
  clearLogBtn.addEventListener('click', () => {
    if (pipelineLogConsole) {
      pipelineLogConsole.innerHTML = '';
      updateLogCount();
    }
  });
}

if (toggleApiKeyBtn && youtubeApiKeyInput) {
  toggleApiKeyBtn.addEventListener('click', () => {
    const isPassword = youtubeApiKeyInput.type === 'password';
    youtubeApiKeyInput.type = isPassword ? 'text' : 'password';
    toggleApiKeyBtn.textContent = isPassword ? '隐藏' : '显示';
  });
}

if (platformSelect) {
  platformSelect.addEventListener('change', () => {
    updatePlatformDependentUi();
  });
}

if (toggleOpenrouterKeyBtn && openrouterApiKeyInput) {
  toggleOpenrouterKeyBtn.addEventListener('click', () => {
    const isPassword = openrouterApiKeyInput.type === 'password';
    openrouterApiKeyInput.type = isPassword ? 'text' : 'password';
    toggleOpenrouterKeyBtn.textContent = isPassword ? '隐藏' : '显示';
  });
}

/**
 * 将新的 analysis_data.json 结果应用到界面和内存状态。
 * @param {{ filePath: string, data: any }} result
 */
function applyNewAnalysisResult(result) {
  state.data = result.data;
  state.filePath = result.filePath;
  state.activeKeyword = null;
  state.audioAnalysisByVideoId = {};
  resetVideoSummaryPanel();

  renderMeta();
  renderKeywords();
  updateFileLabelSummary();

  const firstKeywordItem = keywordList.querySelector('.keyword-item');
  if (firstKeywordItem) {
    firstKeywordItem.click();
  } else {
    clearInsightsAndVideos();
  }
}

/**
 * 计算当前数据集的一些全局统计。
 * @param {any} data
 */
function computeGlobalStats(data) {
  const stats = {
    keywordCount: 0,
    videoCount: 0,
    totalViews: 0,
    avgQuality: null,
    avgSentiment: null,
    avgKol: null
  };

  if (!data || !data.keywords) {
    return stats;
  }

  const entries = Object.values(data.keywords);
  stats.keywordCount = entries.length;

  let qualitySum = 0;
  let sentimentSum = 0;
  let kolSum = 0;
  let avgCount = 0;

  for (const info of entries) {
    const videos = info.top_videos || info.videos || [];
    const videoCount = info.video_count || videos.length || 0;
    stats.videoCount += videoCount;

    for (const v of videos) {
      const views =
        v.views ||
        v.statistics?.viewCount ||
        v.metadata?.statistics?.viewCount;
      const nViews = Number(views);
      if (Number.isFinite(nViews)) {
        stats.totalViews += nViews;
      }
    }

    const avg = info.average_scores || {};
    if (typeof avg.content_quality_score === 'number') {
      qualitySum += avg.content_quality_score;
      avgCount++;
    }
    if (typeof avg.audience_sentiment_score === 'number') {
      sentimentSum += avg.audience_sentiment_score;
    }
    if (typeof avg.kol_potential_score === 'number') {
      kolSum += avg.kol_potential_score;
    }
  }

  if (avgCount > 0) {
    stats.avgQuality = qualitySum / avgCount;
    stats.avgSentiment = sentimentSum / avgCount;
    stats.avgKol = kolSum / avgCount;
  }

  return stats;
}

function updateFileLabelSummary() {
  const data = state.data;
  if (!data) {
    fileLabel.textContent = '尚未选择 / 生成 analysis_data.json';
    return;
  }

  const stats = computeGlobalStats(data);
  const mainKeyword = (data.meta && data.meta.main_keyword) || 'N/A';

  const parts = [];
  parts.push(`已加载「${mainKeyword}」`);
  parts.push(`关键词 ${stats.keywordCount} 个`);
  parts.push(`视频 ${stats.videoCount} 条`);
  if (stats.totalViews > 0) {
    parts.push(`总观看 ${numberLike(stats.totalViews)}`);
  }

  fileLabel.textContent = parts.join(' · ');
}

function renderMeta() {
  const data = state.data;
  if (!data || !data.meta) return;

  leftEmpty.hidden = true;
  metaSection.hidden = false;
  metaBadge.hidden = false;

  metaBadgeText.textContent = `主关键词：${data.meta.main_keyword || 'N/A'}`;

  const items = [];

  items.push({
    label: '生成时间',
    value: data.meta.generated_at || '未知'
  });

  items.push({
    label: '主关键词',
    value: data.meta.main_keyword || '未设置'
  });

  items.push({
    label: '竞品数量',
    value: (data.meta.competitor_keywords || []).length.toString()
  });

  metaGrid.innerHTML = '';
  for (const item of items) {
    const labelEl = document.createElement('div');
    labelEl.className = 'meta-item-label';
    labelEl.textContent = item.label;

    const valueEl = document.createElement('div');
    valueEl.className = 'meta-item-value';
    valueEl.textContent = item.value;

    metaGrid.appendChild(labelEl);
    metaGrid.appendChild(valueEl);
  }

  if (metaStats) {
    const stats = computeGlobalStats(data);
    metaStats.innerHTML = '';

    const cards = [
      {
        icon: '🎬',
        main: `${stats.videoCount}`,
        sub: '总视频数'
      },
      {
        icon: '👁',
        main: stats.totalViews > 0 ? numberLike(stats.totalViews) : '--',
        sub: '总观看量'
      },
      {
        icon: '⭐',
        main:
          typeof stats.avgQuality === 'number'
            ? stats.avgQuality.toFixed(1)
            : '--',
        sub: '平均内容评分'
      }
    ];

    for (const card of cards) {
      const el = document.createElement('div');
      el.className = 'meta-stat-card';

      const iconEl = document.createElement('div');
      iconEl.className = 'meta-stat-icon';
      iconEl.textContent = card.icon;

      const textWrap = document.createElement('div');

      const mainEl = document.createElement('div');
      mainEl.className = 'meta-stat-main';
      mainEl.textContent = card.main;

      const subEl = document.createElement('div');
      subEl.className = 'meta-stat-sub';
      subEl.textContent = card.sub;

      textWrap.appendChild(mainEl);
      textWrap.appendChild(subEl);

      el.appendChild(iconEl);
      el.appendChild(textWrap);

      metaStats.appendChild(el);
    }
  }
}

function renderKeywords() {
  const data = state.data;
  if (!data || !data.keywords) return [];

  keywordList.innerHTML = '';
  const entries = Object.entries(data.keywords);

  if (!entries.length) {
    const tip = document.createElement('div');
    tip.className = 'error';
    tip.textContent = 'analysis_data.json 中未找到关键词数据。';
    keywordList.appendChild(tip);
    return [];
  }

  for (const [keyword, info] of entries) {
    const item = document.createElement('div');
    item.className = 'keyword-item';
    item.dataset.keyword = keyword;

    const pill = document.createElement('div');
    pill.className = 'keyword-pill';

    const name = document.createElement('div');
    name.className = 'keyword-name';
    name.textContent = keyword;

    const meta = document.createElement('div');
    meta.className = 'keyword-meta';
    const videoCount = info.video_count || (info.videos ? info.videos.length : 0) || 0;
    const type = info.search_config?.keyword_type || 'unknown';
    meta.textContent = `${type} · 视频数 ${videoCount}`;

    pill.appendChild(name);
    pill.appendChild(meta);

    const score = document.createElement('div');
    score.className = 'score-badge';
    const avg = info.average_scores || {};
    const qs = formatScore(avg.content_quality_score);
    const as = formatScore(avg.audience_sentiment_score);
    const ks = formatScore(avg.kol_potential_score);
    score.textContent = `内容 ${qs} / 情感 ${as} / KOL ${ks}`;

    item.appendChild(pill);
    item.appendChild(score);

    item.addEventListener('click', () => {
      state.activeKeyword = keyword;
      updateActiveKeywordHighlight();
      renderInsightsForKeyword(keyword);
      renderVideosForKeyword(keyword);
    });

    keywordList.appendChild(item);
  }

  return entries;
}

function updateActiveKeywordHighlight() {
  const items = keywordList.querySelectorAll('.keyword-item');
  items.forEach((el) => {
    if (el.dataset.keyword === state.activeKeyword) {
      el.classList.add('active');
    } else {
      el.classList.remove('active');
    }
  });
}

function clearInsightsAndVideos() {
  keywordPanelTitle.textContent = '关键词洞察';
  insightsGrid.hidden = true;
  insightEmpty.hidden = false;
  videoTableWrapper.hidden = true;
  videoEmpty.hidden = false;
  videoCountPill.hidden = true;
  videoTableBody.innerHTML = '';
  resetVideoSummaryPanel();
}

function resetVideoSummaryPanel() {
  if (videoSummaryEmpty) videoSummaryEmpty.hidden = false;
  if (videoSummaryContent) videoSummaryContent.hidden = true;
  if (videoSummaryTitle) videoSummaryTitle.textContent = '';
  if (videoSummaryMeta) videoSummaryMeta.textContent = '';
  if (videoSummaryBody) videoSummaryBody.textContent = '';
}

function resolveVideoSummary(video, audioResult) {
  const audioSummary = (audioResult && audioResult.summary ? String(audioResult.summary) : '').trim();

  if (audioSummary) {
    return {
      text: audioSummary,
      source: audioResult.llmUsed ? '音频转写 + LLM 摘要' : '音频转写摘要'
    };
  }
  return {
    text: '该视频尚未生成音频摘要。请先点击“下载音频并摘要”，完成后再查看。',
    source: '暂无摘要'
  };
}

function showVideoSummary(video, audioResult) {
  const summary = resolveVideoSummary(video, audioResult);
  const title = (video.title || video.metadata?.title || '未命名视频').trim();
  const channel = (
    video.channel_title ||
    video.metadata?.channel_title ||
    video.metadata?.channel?.title ||
    '未知频道'
  ).trim();

  if (videoSummaryEmpty) videoSummaryEmpty.hidden = true;
  if (videoSummaryContent) videoSummaryContent.hidden = false;
  if (videoSummaryTitle) videoSummaryTitle.textContent = title;
  if (videoSummaryMeta) videoSummaryMeta.textContent = `${channel} · 来源：${summary.source}`;
  if (videoSummaryBody) videoSummaryBody.textContent = summary.text;
}

function renderInsightsForKeyword(keyword) {
  const data = state.data;
  if (!data || !data.keywords || !data.keywords[keyword]) return;

  const info = data.keywords[keyword];

  keywordPanelTitle.textContent = `关键词洞察 · ${keyword}`;
  insightEmpty.hidden = true;
  insightsGrid.hidden = false;
  insightsGrid.innerHTML = '';

  const ins = info.insights || {};

  const cards = [
    {
      title: '📌 内容摘要与亮点',
      text:
        ins.content_summary ||
        [ins.highlights, ins.improvement_suggestions].filter(Boolean).join('\n\n') ||
        'analysis_data.json 中未提供内容摘要。'
    },
    {
      title: '👥 评论与受众画像',
      text:
        ins.comments_summary ||
        [ins.audience_personas, ins.key_comment_themes].filter(Boolean).join('\n\n') ||
        'analysis_data.json 中未提供评论相关洞察。'
    },
    {
      title: '📈 情感与竞争策略',
      text:
        ins.sentiment_overview ||
        [ins.sentiment_distribution, ins.competitor_strategy].filter(Boolean).join('\n\n') ||
        'analysis_data.json 中未提供情感或竞争策略相关洞察。'
    }
  ];

  for (const card of cards) {
    const wrapper = document.createElement('div');
    wrapper.className = 'insight-card';

    const title = document.createElement('div');
    title.className = 'insight-title';
    title.textContent = card.title;

    const body = document.createElement('div');
    body.className = 'insight-body';
    body.textContent = card.text;

    wrapper.appendChild(title);
    wrapper.appendChild(body);
    insightsGrid.appendChild(wrapper);
  }
}

function renderVideosForKeyword(keyword) {
  const data = state.data;
  if (!data || !data.keywords || !data.keywords[keyword]) return;
  resetVideoSummaryPanel();

  const info = data.keywords[keyword];
  const videos = info.top_videos || info.videos || [];

  if (!videos.length) {
    videoTableWrapper.hidden = true;
    videoEmpty.hidden = false;
    videoCountPill.hidden = true;
    videoTableBody.innerHTML = '';
    resetVideoSummaryPanel();
    return;
  }

  videoEmpty.hidden = true;
  videoTableWrapper.hidden = false;

  videoCountPill.hidden = false;
  videoCountPill.textContent = `视频数：${videos.length}`;

  videoTableBody.innerHTML = '';

  videos.forEach((video, idx) => {
    const tr = document.createElement('tr');
    const videoId = video.video_id || video.metadata?.video_id || '';
    const videoUrl =
      video.video_url ||
      video.url ||
      (videoId ? `https://www.youtube.com/watch?v=${videoId}` : '');

    const tdRank = document.createElement('td');
    tdRank.textContent = (video.rank || idx + 1).toString();

    const tdThumb = document.createElement('td');
    const thumbnailUrl =
      video.thumbnail_url ||
      video.thumbnail ||
      video.metadata?.thumbnail_url ||
      video.metadata?.thumbnail ||
      '';
    if (thumbnailUrl) {
      const img = document.createElement('img');
      img.className = 'thumb-img';
      img.src = thumbnailUrl;
      img.alt = video.title || 'thumbnail';
      img.loading = 'lazy';
      if (videoUrl) {
        img.title = '点击在浏览器打开视频';
        img.addEventListener('click', async () => {
          await openVideoInBrowser(videoUrl);
        });
      }
      tdThumb.appendChild(img);
    } else {
      const fallback = document.createElement('div');
      fallback.className = 'thumb-fallback';
      fallback.textContent = '无封面';
      tdThumb.appendChild(fallback);
    }

    const tdTitle = document.createElement('td');
    const titleDiv = document.createElement('div');
    titleDiv.className = 'video-title video-title-link';
    titleDiv.textContent = video.title || video.metadata?.title || '未命名视频';
    if (videoUrl) {
      titleDiv.title = '点击在浏览器打开视频';
      titleDiv.addEventListener('click', async () => {
        await openVideoInBrowser(videoUrl);
      });
    } else {
      titleDiv.classList.remove('video-title-link');
    }
    const channelDiv = document.createElement('div');
    channelDiv.className = 'video-channel';
    channelDiv.textContent =
      video.channel_title ||
      video.metadata?.channel_title ||
      video.metadata?.channel?.title ||
      '未知频道';
    tdTitle.appendChild(titleDiv);
    tdTitle.appendChild(channelDiv);

    const audioResult = videoId ? state.audioAnalysisByVideoId[videoId] : null;
    if (audioResult && audioResult.summary) {
      const summaryDiv = document.createElement('div');
      summaryDiv.className = 'audio-summary';
      summaryDiv.textContent = `音频摘要：${audioResult.summary}`;
      tdTitle.appendChild(summaryDiv);
    }

    const tdStats = document.createElement('td');
    const views = numberLike(
      video.views ||
        video.statistics?.viewCount ||
        video.metadata?.statistics?.viewCount
    );
    const likes = numberLike(
      video.likes ||
        video.statistics?.likeCount ||
        video.metadata?.statistics?.likeCount
    );
    const comments = numberLike(
      video.comments_count ||
        video.statistics?.commentCount ||
        video.metadata?.statistics?.commentCount
    );
    tdStats.textContent = `${views} 观看 · ${likes} 赞 · ${comments} 评`;

    const tdDuration = document.createElement('td');
    tdDuration.textContent = formatDuration(
      video.duration_seconds || video.metadata?.duration_seconds || 0
    );

    const tdScores = document.createElement('td');
    const qs = formatScore(
      video.content_quality_score ||
        video.scores?.content_quality_score ||
        video.metadata?.scores?.content_quality_score
    );
    const as = formatScore(
      video.audience_sentiment_score ||
        video.scores?.audience_sentiment_score ||
        video.metadata?.scores?.audience_sentiment_score
    );
    const ks = formatScore(
      video.kol_potential_score ||
        video.scores?.kol_potential_score ||
        video.metadata?.scores?.kol_potential_score
    );
    tdScores.textContent = `${as} / ${qs} / ${ks}`;

    const tdActions = document.createElement('td');
    const actionWrap = document.createElement('div');
    actionWrap.style.display = 'flex';
    actionWrap.style.flexDirection = 'column';
    actionWrap.style.gap = '6px';

    const viewSummaryBtn = document.createElement('button');
    viewSummaryBtn.className = 'table-action-btn';
    const hasAudioSummary = Boolean(
      audioResult && audioResult.summary && String(audioResult.summary).trim()
    );
    viewSummaryBtn.textContent = hasAudioSummary ? '查看摘要' : '先生成摘要';
    viewSummaryBtn.disabled = !hasAudioSummary;
    if (hasAudioSummary) {
      viewSummaryBtn.addEventListener('click', () => {
        showVideoSummary(video, audioResult);
      });
    }

    const audioBtn = document.createElement('button');
    audioBtn.className = 'table-action-btn';
    audioBtn.textContent = audioResult ? '重新分析音频' : '下载音频并摘要';
    audioBtn.addEventListener('click', async () => {
      if (!window.ytAnalyzer || !window.ytAnalyzer.downloadAndAnalyzeAudio) {
        appendPipelineLog('stderr', '[音频分析] 当前版本未暴露 downloadAndAnalyzeAudio 接口');
        return;
      }
      audioBtn.disabled = true;
      const oldText = audioBtn.textContent;
      audioBtn.textContent = '处理中...';
      setRunState('running', '状态：音频分析中');
      setPipelineProgress(0, '准备下载音频');
      try {
        const payload = {
          videoUrl,
          videoId,
          title: video.title || video.metadata?.title || '',
          whisperModel: (whisperModelSelect?.value || '').trim(),
          openrouterApiKey: (openrouterApiKeyInput?.value || '').trim(),
          openrouterModel: (llmModelSelect?.value || '').trim(),
          channelTitle:
            video.channel_title ||
            video.metadata?.channel_title ||
            video.metadata?.channel?.title ||
            ''
        };
        const result = await window.ytAnalyzer.downloadAndAnalyzeAudio(payload);
        if (!result || result.ok !== true) {
          throw new Error((result && result.error) || '音频分析失败');
        }

        if (videoId) {
          state.audioAnalysisByVideoId[videoId] = {
            summary: result.summary || '',
            audioPath: result.audio_path || '',
            transcriptPath: result.transcript_path || '',
            whisperModel: result.whisper_model || '',
            llmUsed: result.llm_used === true
          };
        }

        appendPipelineLog(
          'status',
          `[音频分析] ${payload.title || videoId || 'unknown'} 完成，模型=${result.whisper_model || 'unknown'}`
        );
        setPipelineProgress(100, '音频摘要完成');
        setRunState('success', '状态：音频分析完成');
        showVideoSummary(video, state.audioAnalysisByVideoId[videoId] || null);
        renderVideosForKeyword(keyword);
      } catch (err) {
        appendPipelineLog(
          'stderr',
          `[音频分析] 失败：${err && err.message ? err.message : '未知错误'}`
        );
        setPipelineProgress(null, '音频分析失败');
        setRunState('failed', '状态：音频分析失败');
        audioBtn.textContent = oldText;
      } finally {
        audioBtn.disabled = false;
      }
    });
    actionWrap.appendChild(viewSummaryBtn);
    actionWrap.appendChild(audioBtn);
    tdActions.appendChild(actionWrap);

    tr.appendChild(tdRank);
    tr.appendChild(tdThumb);
    tr.appendChild(tdTitle);
    tr.appendChild(tdStats);
    tr.appendChild(tdDuration);
    tr.appendChild(tdScores);
    tr.appendChild(tdActions);
    videoTableBody.appendChild(tr);
  });
}

async function openVideoInBrowser(url) {
  if (!url || !window.ytAnalyzer || !window.ytAnalyzer.openExternalUrl) return;
  try {
    const result = await window.ytAnalyzer.openExternalUrl(url);
    if (!result || result.ok !== true) {
      const msg = result && result.error ? result.error : '无法打开外部链接';
      appendPipelineLog('stderr', `[UI] 打开视频失败：${msg}`);
    }
  } catch (err) {
    appendPipelineLog(
      'stderr',
      `[UI] 打开视频失败：${err && err.message ? err.message : '未知错误'}`
    );
  }
}

function formatScore(v) {
  if (typeof v !== 'number') return '--';
  return v.toFixed(1);
}

function numberLike(v) {
  const n = Number(v);
  if (!Number.isFinite(n)) return '--';
  if (n >= 1_000_000) return (n / 1_000_000).toFixed(1) + 'M';
  if (n >= 1_000) return (n / 1_000).toFixed(1) + 'K';
  return n.toString();
}

function formatDuration(v) {
  const n = Number(v);
  if (!Number.isFinite(n) || n <= 0) return '--';

  const hours = Math.floor(n / 3600);
  const minutes = Math.floor((n % 3600) / 60);
  const seconds = Math.floor(n % 60);
  if (hours > 0) {
    return `${hours}:${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`;
  }
  return `${minutes}:${String(seconds).padStart(2, '0')}`;
}

function appendPipelineLog(stream, message) {
  if (!pipelineLogConsole) return;
  const lines = String(message || '').split(/\r?\n/).filter((line) => line.length > 0);
  if (!lines.length) return;

  for (const line of lines) {
    const row = document.createElement('div');
    row.className = `log-line log-${stream || 'stdout'}`;

    const now = new Date();
    const hh = String(now.getHours()).padStart(2, '0');
    const mm = String(now.getMinutes()).padStart(2, '0');
    const ss = String(now.getSeconds()).padStart(2, '0');

    row.textContent = `[${hh}:${mm}:${ss}] ${line}`;
    pipelineLogConsole.appendChild(row);
  }

  const maxLines = 300;
  while (pipelineLogConsole.childElementCount > maxLines) {
    pipelineLogConsole.removeChild(pipelineLogConsole.firstChild);
  }
  updateLogCount();
  pipelineLogConsole.scrollTop = pipelineLogConsole.scrollHeight;
}

function updateLogCount() {
  if (!logCountBadge || !pipelineLogConsole) return;
  logCountBadge.textContent = `${pipelineLogConsole.childElementCount} 行`;
}

function setRunState(kind, text) {
  if (!runState) return;
  runState.classList.remove('running', 'success', 'failed');
  if (kind === 'running') runState.classList.add('running');
  if (kind === 'success') runState.classList.add('success');
  if (kind === 'failed') runState.classList.add('failed');
  runState.textContent = text;
}

function setPipelineProgress(value, label) {
  if (!pipelineProgressWrap) return;

  if (typeof value === 'number' && Number.isFinite(value)) {
    const safe = Math.max(0, Math.min(100, Math.round(value)));
    if (pipelineProgressBar) pipelineProgressBar.style.width = `${safe}%`;
    if (pipelineProgressPercent) pipelineProgressPercent.textContent = `${safe}%`;
  }

  if (typeof label === 'string' && label.trim()) {
    if (pipelineProgressLabel) pipelineProgressLabel.textContent = `进度：${label.trim()}`;
  }
}

function initPipelineLogSubscription() {
  if (!window.ytAnalyzer || !window.ytAnalyzer.onPipelineLog) return;
  unsubscribePipelineLog = window.ytAnalyzer.onPipelineLog((payload) => {
    if (!payload || !payload.message) return;
    appendPipelineLog(payload.stream || 'stdout', payload.message);
  });
}

function initPipelineProgressSubscription() {
  if (!window.ytAnalyzer || !window.ytAnalyzer.onPipelineProgress) return;
  unsubscribePipelineProgress = window.ytAnalyzer.onPipelineProgress((payload) => {
    if (!payload) return;
    setPipelineProgress(payload.value, payload.label || '运行中');
  });
}

function initSavedInputs() {
  try {
    const savedKey = localStorage.getItem('ytAnalyzer.youtubeApiKey') || '';
    const savedMainKeyword = localStorage.getItem('ytAnalyzer.mainKeyword') || '';
    const savedPlatform = localStorage.getItem('ytAnalyzer.platform') || 'youtube';
    const savedTimeRange = localStorage.getItem('ytAnalyzer.timeRange') || '1w';
    const savedSortOrder = localStorage.getItem('ytAnalyzer.sortOrder') || 'viewCount';
    const savedMainMaxResults = localStorage.getItem('ytAnalyzer.mainMaxResults') || '5';
    const savedCompetitorMaxResults = localStorage.getItem('ytAnalyzer.competitorMaxResults') || '5';
    const savedMinDurationSeconds = localStorage.getItem('ytAnalyzer.minDurationSeconds') || '0';
    const savedMaxDurationSeconds = localStorage.getItem('ytAnalyzer.maxDurationSeconds') || '0';
    const savedCompetitors = localStorage.getItem('ytAnalyzer.competitorKeywords') || '';
    const savedOpenrouterKey = localStorage.getItem('ytAnalyzer.openrouterApiKey') || '';
    const savedWhisperModel = localStorage.getItem('ytAnalyzer.whisperModel') || 'small';
    const savedLlmModel = localStorage.getItem('ytAnalyzer.llmModel') || 'openai/gpt-4o-mini';
    const savedAggregateModels = localStorage.getItem('ytAnalyzer.aggregateModels') || '';

    if (youtubeApiKeyInput && savedKey) youtubeApiKeyInput.value = savedKey;
    if (mainKeywordInput && savedMainKeyword) mainKeywordInput.value = savedMainKeyword;
    if (platformSelect) platformSelect.value = savedPlatform;
    if (timeRangeSelect) timeRangeSelect.value = savedTimeRange;
    if (sortOrderSelect) sortOrderSelect.value = savedSortOrder;
    if (mainMaxResultsInput) mainMaxResultsInput.value = savedMainMaxResults;
    if (competitorMaxResultsInput) competitorMaxResultsInput.value = savedCompetitorMaxResults;
    if (minDurationInput) minDurationInput.value = savedMinDurationSeconds;
    if (maxDurationInput) maxDurationInput.value = savedMaxDurationSeconds;
    if (whisperModelSelect) whisperModelSelect.value = savedWhisperModel;
    if (llmModelSelect) llmModelSelect.value = savedLlmModel;
    if (openrouterApiKeyInput && savedOpenrouterKey) openrouterApiKeyInput.value = savedOpenrouterKey;
    if (aggregateModelsInput && savedAggregateModels) aggregateModelsInput.value = savedAggregateModels;
    if (competitorKeywordsInput && savedCompetitors) {
      competitorKeywordsInput.value = savedCompetitors;
    }
  } catch {
  }

  updatePlatformDependentUi();
}

// 页面脚本加载完成后立刻进行一次环境检测
initEnvironmentCheck();
initPipelineLogSubscription();
initPipelineProgressSubscription();
initSavedInputs();
updateLogCount();
setPipelineProgress(0, '等待开始');
setRunState('idle', '状态：空闲');

