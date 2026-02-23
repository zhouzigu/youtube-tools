from __future__ import annotations

import argparse
import json
import re
import shutil
import os
from datetime import datetime
from pathlib import Path
from typing import Optional

import httpx


def _safe_stem(value: str) -> str:
    clean = re.sub(r"[^\w\-\.]+", "_", value.strip())
    return clean[:120] if clean else "video"


def _download_audio(video_url: str, output_dir: Path, file_stem: str) -> Path:
    from yt_dlp import YoutubeDL

    output_dir.mkdir(parents=True, exist_ok=True)
    output_tpl = str(output_dir / f"{file_stem}.%(ext)s")
    opts = {
        "format": "bestaudio/best",
        "outtmpl": output_tpl,
        "noplaylist": True,
        "quiet": True,
        "no_warnings": True,
        "noprogress": True,
        "socket_timeout": 20,
        "retries": 2,
        "extractor_retries": 2,
    }
    ffmpeg_ok = bool(shutil.which("ffmpeg")) and bool(shutil.which("ffprobe"))
    if ffmpeg_ok:
        opts["postprocessors"] = [
            {
                "key": "FFmpegExtractAudio",
                "preferredcodec": "mp3",
                "preferredquality": "192",
            }
        ]
    with YoutubeDL(opts) as ydl:
        ydl.download([video_url])

    target = output_dir / f"{file_stem}.mp3"
    if target.exists():
        return target
    fallback = list(output_dir.glob(f"{file_stem}.*"))
    if fallback:
        return fallback[0]
    raise RuntimeError("audio output not found")


def _transcribe(audio_path: Path, model_size: str, model_cache_dir: Path) -> str:
    from faster_whisper import WhisperModel

    os.environ.setdefault("HF_HUB_DISABLE_SYMLINKS_WARNING", "1")
    compute_type = (os.getenv("WHISPER_COMPUTE_TYPE") or "int8").strip() or "int8"
    model_cache_dir.mkdir(parents=True, exist_ok=True)
    model = WhisperModel(
        model_size or "base",
        device="cpu",
        compute_type=compute_type,
        download_root=str(model_cache_dir),
    )
    segments, _ = model.transcribe(str(audio_path))
    parts = []
    for segment in segments:
        text = (segment.text or "").strip()
        if text:
            parts.append(text)
    return "\n".join(parts)


async def _llm_summary(
    transcript: str,
    title: str,
    channel_title: str,
    model: str,
    api_key: str,
) -> Optional[str]:
    if not api_key:
        return None

    normalized_key = re.sub(r"^Bearer\s+", "", api_key.strip(), flags=re.IGNORECASE)
    normalized_model = (model or "openai/gpt-4o-mini").strip()
    endpoint = "https://openrouter.ai/api/v1/chat/completions"
    if normalized_key.startswith("sk-or-"):
        endpoint = "https://openrouter.ai/api/v1/chat/completions"
    elif "deepseek" in normalized_model.lower() or normalized_key.startswith("sk-"):
        endpoint = "https://api.deepseek.com/chat/completions"
        if normalized_model.startswith("deepseek/"):
            normalized_model = normalized_model.split("/", 1)[1]
        if not normalized_model:
            normalized_model = "deepseek-chat"

    prompt = (
        "请基于以下视频转写内容，输出一段中文摘要（100-160字），并给出3条要点。"
        f"\n标题: {title or '未知'}"
        f"\n频道: {channel_title or '未知'}"
        f"\n转写内容:\n{transcript[:6000]}"
    )

    payload = {
        "model": normalized_model,
        "messages": [
            {"role": "system", "content": "你是严谨的视频内容摘要助手。"},
            {"role": "user", "content": prompt},
        ],
        "temperature": 0.2,
        "max_tokens": 320,
    }
    headers = {
        "Authorization": f"Bearer {normalized_key}",
        "Content-Type": "application/json",
    }

    try:
        async with httpx.AsyncClient(timeout=35.0) as client:
            resp = await client.post(
                endpoint,
                headers=headers,
                json=payload,
            )
        if resp.status_code != 200:
            return None
        data = resp.json()
        choices = data.get("choices", [])
        if not choices:
            return None
        content = choices[0].get("message", {}).get("content")
        if isinstance(content, str) and content.strip():
            return content.strip()
        return None
    except Exception:
        return None


def _fallback_summary(transcript: str) -> str:
    if not transcript.strip():
        return "未识别到可用转写文本，无法生成摘要。"

    lines = [line.strip() for line in transcript.splitlines() if line.strip()]
    joined = " ".join(lines)
    brief = joined[:260] + ("…" if len(joined) > 260 else "")

    words = re.findall(r"[\w\u4e00-\u9fff]+", transcript.lower())
    stop_words = {
        "the", "and", "for", "that", "with", "this", "you", "are", "was",
        "is", "to", "of", "a", "in", "on", "it", "我", "你", "他", "她",
        "我们", "你们", "他们", "是", "了", "在", "和", "的", "就", "都",
    }
    freq = {}
    for word in words:
        if len(word) < 2 or word in stop_words:
            continue
        freq[word] = freq.get(word, 0) + 1
    top_words = sorted(freq.items(), key=lambda item: item[1], reverse=True)[:5]
    keywords = "、".join(word for word, _ in top_words) if top_words else "无"

    return f"内容摘要：{brief}\n关键高频词：{keywords}"


def main() -> int:
    parser = argparse.ArgumentParser(description="Download single video audio and produce summary")
    parser.add_argument("--video-url", required=True)
    parser.add_argument("--video-id", default="")
    parser.add_argument("--title", default="")
    parser.add_argument("--channel-title", default="")
    parser.add_argument("--project-root", default=".")
    args = parser.parse_args()

    project_root = Path(args.project_root).resolve()
    timestamp = datetime.now().strftime("%Y%m%d_%H%M%S")
    video_stem = _safe_stem(args.video_id or args.title or "video")
    output_dir = project_root / "downloads" / "audio" / timestamp
    model_cache_dir = project_root / "models" / "faster-whisper"

    model_size = ("base").strip()
    try:
        import os

        model_size = (os.getenv("WHISPER_MODEL_SIZE") or "base").strip() or "base"
        openrouter_key = (os.getenv("OPENROUTER_API_KEY") or "").strip()
        openrouter_model = (os.getenv("OPENROUTER_MODEL") or "openai/gpt-4o-mini").strip()
    except Exception:
        openrouter_key = ""
        openrouter_model = "openai/gpt-4o-mini"

    audio_path = _download_audio(args.video_url, output_dir, video_stem)
    transcript = _transcribe(audio_path, model_size, model_cache_dir)

    summary = None
    used_llm = False
    if openrouter_key:
        import asyncio

        summary = asyncio.run(
            _llm_summary(
                transcript=transcript,
                title=args.title,
                channel_title=args.channel_title,
                model=openrouter_model,
                api_key=openrouter_key,
            )
        )
        used_llm = bool(summary)

    if not summary:
        summary = _fallback_summary(transcript)

    transcript_path = output_dir / f"{video_stem}.transcript.txt"
    transcript_path.write_text(transcript, encoding="utf-8")

    out = {
        "ok": True,
        "video_id": args.video_id,
        "video_url": args.video_url,
        "audio_path": str(audio_path),
        "transcript_path": str(transcript_path),
        "transcript_length": len(transcript),
        "summary": summary,
        "whisper_model": model_size,
        "llm_used": used_llm,
    }
    print(json.dumps(out, ensure_ascii=False))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
