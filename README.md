# 视频分析助手

一个基于 **Electron + Python** 的桌面工具，核心能力聚焦三件事：
- 一键抓取热门视频并评分
- AI 大模型自动总结
- AI 语音模型自动分析视频内容

---

## 1. 功能概览

- 一键抓取热门视频并评分：支持 YouTube / Bilibili，按关键词、热度排序抓取并自动计算评分
- AI 大模型自动总结：对抓取结果与转写文本自动生成结构化摘要与洞察
- AI 语音模型自动分析视频内容：`yt-dlp` 下载音频 + `faster-whisper` 转写并提炼重点
- 多平台抓取：YouTube / Bilibili
- 多关键词分析：主关键词 + 竞品关键词
- 抓取过滤：发布时间、时长区间、抓取数量、排序方式
- 报告输出：按时间戳保存到 `results/<timestamp>/analysis_data.json`
- 前端查看：关键词洞察、视频列表、视频摘要详情、运行日志

---

## 2. 技术栈

- 前端桌面：Electron
- 后端分析：Python 3
- 核心依赖：
  - `yt-dlp`
  - `faster-whisper`
  - `httpx`
  - `python-dotenv`

---

## 3. 快速开始

### 3.0 一键运行（跨平台推荐）

在项目根目录执行：

```bash
npm run oneclick
```

该命令会自动完成：
- 安装 Node 依赖（首次）
- 创建 Python 虚拟环境 `.venv`（首次）
- 安装 `requirements.txt` 依赖
- 启动 Electron 应用

### 3.1 安装 Node 依赖

```bash
npm install
```

### 3.2 创建 Python 虚拟环境并安装依赖

Windows PowerShell:

```powershell
python -m venv .venv
.\.venv\Scripts\Activate.ps1
pip install -r requirements.txt
```

### 3.3 配置 `.env`

在项目根目录创建 `.env`（可按需填写）：

```env
# YouTube 抓取（选择 YouTube 平台时建议配置）
YOUTUBE_API_KEY=

# LLM 摘要（可用 OpenRouter 或 DeepSeek）
OPENROUTER_API_KEY=
OPENROUTER_MODEL=openai/gpt-4o-mini

# 可选开关
ENABLE_AUDIO_DOWNLOAD=true
ENABLE_TRANSCRIPTION=true
ENABLE_LLM=true
WHISPER_MODEL_SIZE=small
WHISPER_COMPUTE_TYPE=int8
USE_CACHE=true
```

> 说明：
> - Bilibili 抓取不依赖 `YOUTUBE_API_KEY`。
> - `OPENROUTER_API_KEY` 为空时，会回退为本地摘要逻辑。

### 3.4 启动桌面应用

```bash
npm start
```

---

## 4. 前端使用流程

1. 选择平台（YouTube / Bilibili）
2. 输入主关键词（可选竞品关键词）
3. 设置过滤条件：发布时间、排序、抓取数、时长区间
4. 配置 Whisper 模型和 LLM（可点击“测试 AI 连接”）
5. 点击 **开始抓取并分析**
6. 在“视频列表”中点击 **下载音频并摘要**
7. 完成后点击 **查看摘要**，在“视频摘要详情”查看结果

> 当前逻辑：必须先执行“下载音频并摘要”，才可查看该视频摘要。

---

## 5. 输出与目录说明

- 分析结果：`results/<timestamp>/`
  - `step_01_...json` 到 `step_05_...json`
  - `analysis_data.json`（最终报告）
- 单视频音频分析：`downloads/audio/<timestamp>/`
- Whisper 模型缓存：`models/faster-whisper/`

---

## 6. 目录清理（已内置脚本）

预览将删除哪些历史目录（不执行删除）：

```bash
npm run cleanup:preview
```

执行清理（默认保留最新 8 份时间戳目录）：

```bash
npm run cleanup:apply
```

脚本位置：`scripts/cleanup_outputs.py`

---

## 7. 常见问题

### Q1: `ffmpeg/ffprobe not found`
- 现已支持无 ffmpeg 降级运行。
- 若你需要固定输出 mp3，建议安装 ffmpeg 并加入 PATH。

### Q2: `llm_used=false`
- 检查是否配置了 `OPENROUTER_API_KEY`。
- 在界面点击“测试 AI 连接”确认模型可用。

### Q3: 过滤条件修改后结果没变化
- 可能命中缓存。可关闭缓存或使用新一轮运行结果。

### Q4: Windows 下中文输出乱码
- 已尽量设置 UTF-8；仍异常时可在终端设置 UTF-8 编码并重启应用。

---

## 8. 开发入口

- Electron 主进程：`main.js`
- Electron 预加载：`preload.js`
- 渲染层页面：`renderer/index.html`
- 渲染层逻辑：`renderer/renderer.js`
- Python 主入口：`main.py`
- Pipeline 执行器：`src/pipeline/runner.py`
- Pipeline 步骤：`src/pipeline/steps.py`
- 单视频音频分析：`src/pipeline/single_audio_analyzer.py`
- 配置加载：`src/config/app_config.py`

---

## 9. 打包发布（Windows / macOS）

### 9.1 Windows

```bash
npm run dist:win
```

产物目录：`release/`

### 9.2 macOS（推荐用 GitHub Actions）

由于当前开发机是 Windows，mac 应用打包建议走 macOS Runner。

已内置工作流：`.github/workflows/build-mac.yml`

使用步骤：
1. 将代码推送到 GitHub 仓库
2. 打开仓库的 **Actions** 页面
3. 手动运行 **Build macOS App** 工作流
4. 在该次运行的 **Artifacts** 中下载 `mac-build-artifacts`

输出包含：`.dmg` 与 `.zip`（x64 + arm64）

### 9.3 在 Mac 本机打包（可选）

在 macOS 终端执行：

```bash
npm install
npm run dist:mac
```

说明：`dist:mac` 已默认使用 `--publish never`，仅构建安装包，不会触发 GitHub 发布，也不需要 `GH_TOKEN`。

---

## 10. License

MIT
