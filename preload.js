const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('ytAnalyzer', {
  /**
   * 打开系统文件选择框，让用户选择 analysis_data.json，
   * 返回 { filePath, data } 或 null（取消时）。
   */
  selectAnalysisFile: () => ipcRenderer.invoke('select-analysis-file'),

  /**
   * 运行一整次 Python 多关键词分析管道，并自动读取最新 analysis_data.json。
   * @param {{ mainKeyword: string, competitorKeywords?: string[] }} keywordPayload
   * 返回 { filePath, data }。
   */
  runPipeline: (keywordPayload) =>
    ipcRenderer.invoke('run-pipeline', keywordPayload),

  /**
   * 启动时检查运行环境（Python、依赖、目录等），返回状态对象。
   * { ok: boolean, errors: string[], warnings: string[], details?: any }
   */
  checkEnvironment: () => ipcRenderer.invoke('check-environment'),

  /**
   * 一键安装 Python 依赖（会优先使用项目内 .venv）。
   */
  installPythonDependencies: () => ipcRenderer.invoke('install-python-dependencies'),

  /**
   * 订阅 Python 管道日志流。
   * @param {(payload: {stream: 'stdout'|'stderr'|'status', message: string, timestamp: string}) => void} callback
   * @returns {() => void} 取消订阅函数
   */
  onPipelineLog: (callback) => {
    if (typeof callback !== 'function') {
      return () => {};
    }
    const listener = (_event, payload) => callback(payload);
    ipcRenderer.on('pipeline-log', listener);
    return () => {
      ipcRenderer.removeListener('pipeline-log', listener);
    };
  },

  /**
   * 订阅 Python 管道进度。
   * @param {(payload: {value: number, label?: string, timestamp: string}) => void} callback
   * @returns {() => void} 取消订阅函数
   */
  onPipelineProgress: (callback) => {
    if (typeof callback !== 'function') {
      return () => {};
    }
    const listener = (_event, payload) => callback(payload);
    ipcRenderer.on('pipeline-progress', listener);
    return () => {
      ipcRenderer.removeListener('pipeline-progress', listener);
    };
  },

  /**
   * 在系统浏览器打开外部链接。
   * @param {string} url
   */
  openExternalUrl: (url) => ipcRenderer.invoke('open-external-url', url),

  /**
   * 下载单个视频音频并生成摘要。
   * @param {{ videoUrl: string, videoId?: string, title?: string, channelTitle?: string }} payload
   */
  downloadAndAnalyzeAudio: (payload) =>
    ipcRenderer.invoke('download-and-analyze-audio', payload),

  /**
   * 测试 OpenRouter 模型连通性。
   * @param {{ apiKey: string, model: string }} payload
   */
  testLlmConnectivity: (payload) =>
    ipcRenderer.invoke('test-llm-connectivity', payload)
});

