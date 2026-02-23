from __future__ import annotations

import asyncio
import json
import math
import re
import html
import uuid
import shutil
import os
from dataclasses import dataclass
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Any, Dict, List, Optional

import httpx
import requests

from src.config.app_config import AppConfig, SearchConfig


@dataclass
class VideoMetadata:
    """
    核心视频元数据（精简版），以后可以替换为 Pydantic 模型或从 data_models 导入。
    """

    video_id: str
    title: str
    description: str
    channel_title: str
    published_at: str
    views: int
    likes: int
    comments_count: int
    duration_seconds: int = 0
    thumbnail_url: str = ""
    video_url: str = ""


@dataclass
class TranscriptResult:
    """
    Step 2/Whisper 转写结果的占位数据结构。
    """

    text: str
    language: str = "unknown"
    segment_count: int = 0


@dataclass
class ProcessedVideo:
    """
    Step 2 产物：绑定元数据 + 可选音频/转写等信息。
    """

    metadata: VideoMetadata
    transcript: Optional[TranscriptResult] = None
    audio_path: Optional[Path] = None
    processing_status: str = "pending"
    error_message: Optional[str] = None


@dataclass
class AnalyzedVideo:
    """
    Step 3 产物：在 ProcessedVideo 基础上附加分析得分。
    """

    processed_video: ProcessedVideo
    analysis_type: str = "simple"
    audience_sentiment_score: float = 70.0
    kol_potential_score: float = 65.0
    content_quality_score: float = 75.0
    summary: str = ""


@dataclass
class AggregatedAnalysis:
    """
    Step 4 产物：关键词级聚合结果。
    """

    keyword: str
    search_config: SearchConfig
    videos: List[AnalyzedVideo]
    generated_at: datetime
    video_count: int
    average_scores: Dict[str, float]
    top_video_ids: List[str]
    insights: Dict[str, str]


def _safe_int(value: Any, default: int = 0) -> int:
    try:
        return int(value)
    except (TypeError, ValueError):
        return default


def _iso_now() -> str:
    return datetime.now(timezone.utc).isoformat()


def _to_datetime_utc(value: str) -> datetime:
    try:
        return datetime.fromisoformat(value.replace("Z", "+00:00"))
    except ValueError:
        return datetime.now(timezone.utc)


def _parse_iso8601_duration_to_seconds(duration: str) -> int:
    pattern = (
        r"^P(?:\d+Y)?(?:\d+M)?(?:\d+W)?(?:\d+D)?"
        r"(?:T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?)?$"
    )
    match = re.match(pattern, duration or "")
    if not match:
        return 0
    hours = _safe_int(match.group(1))
    minutes = _safe_int(match.group(2))
    seconds = _safe_int(match.group(3))
    return hours * 3600 + minutes * 60 + seconds


def _video_meta_to_dict(meta: VideoMetadata) -> Dict[str, Any]:
    return {
        "video_id": meta.video_id,
        "title": meta.title,
        "description": meta.description,
        "channel_title": meta.channel_title,
        "published_at": meta.published_at,
        "views": meta.views,
        "likes": meta.likes,
        "comments_count": meta.comments_count,
        "duration_seconds": meta.duration_seconds,
        "thumbnail_url": meta.thumbnail_url,
        "video_url": meta.video_url,
    }


def _video_meta_from_dict(data: Dict[str, Any]) -> VideoMetadata:
    return VideoMetadata(
        video_id=str(data.get("video_id", "")),
        title=str(data.get("title", "")),
        description=str(data.get("description", "")),
        channel_title=str(data.get("channel_title", "")),
        published_at=str(data.get("published_at", "")),
        views=_safe_int(data.get("views", 0)),
        likes=_safe_int(data.get("likes", 0)),
        comments_count=_safe_int(data.get("comments_count", 0)),
        duration_seconds=_safe_int(data.get("duration_seconds", 0)),
        thumbnail_url=str(data.get("thumbnail_url", "")),
        video_url=str(data.get("video_url", "")),
    )


def _processed_video_to_dict(item: ProcessedVideo) -> Dict[str, Any]:
    return {
        "metadata": _video_meta_to_dict(item.metadata),
        "transcript": None
        if item.transcript is None
        else {
            "text": item.transcript.text,
            "language": item.transcript.language,
            "segment_count": item.transcript.segment_count,
        },
        "audio_path": str(item.audio_path) if item.audio_path else None,
        "processing_status": item.processing_status,
        "error_message": item.error_message,
    }


def _processed_video_from_dict(data: Dict[str, Any]) -> ProcessedVideo:
    transcript_raw = data.get("transcript")
    transcript = None
    if isinstance(transcript_raw, dict):
        transcript = TranscriptResult(
            text=str(transcript_raw.get("text", "")),
            language=str(transcript_raw.get("language", "unknown")),
            segment_count=_safe_int(transcript_raw.get("segment_count", 0)),
        )
    audio_path_raw = data.get("audio_path")
    return ProcessedVideo(
        metadata=_video_meta_from_dict(data.get("metadata", {})),
        transcript=transcript,
        audio_path=Path(audio_path_raw) if audio_path_raw else None,
        processing_status=str(data.get("processing_status", "pending")),
        error_message=(
            str(data.get("error_message")) if data.get("error_message") is not None else None
        ),
    )


def _analyzed_video_to_dict(item: AnalyzedVideo) -> Dict[str, Any]:
    return {
        "processed_video": _processed_video_to_dict(item.processed_video),
        "analysis_type": item.analysis_type,
        "audience_sentiment_score": item.audience_sentiment_score,
        "kol_potential_score": item.kol_potential_score,
        "content_quality_score": item.content_quality_score,
        "summary": item.summary,
    }


def _analyzed_video_from_dict(data: Dict[str, Any]) -> AnalyzedVideo:
    return AnalyzedVideo(
        processed_video=_processed_video_from_dict(data.get("processed_video", {})),
        analysis_type=str(data.get("analysis_type", "simple")),
        audience_sentiment_score=float(data.get("audience_sentiment_score", 0.0)),
        kol_potential_score=float(data.get("kol_potential_score", 0.0)),
        content_quality_score=float(data.get("content_quality_score", 0.0)),
        summary=str(data.get("summary", "")),
    )


def _clamp_score(value: float) -> float:
    return round(max(0.0, min(100.0, value)), 1)


def _strip_html_tags(value: str) -> str:
    text = html.unescape(value or "")
    return re.sub(r"<[^>]+>", "", text).strip()


def _parse_bilibili_duration_to_seconds(value: str) -> int:
    if not isinstance(value, str) or not value.strip():
        return 0
    parts = [p for p in value.strip().split(":") if p.isdigit()]
    if not parts:
        return 0
    if len(parts) == 3:
        hours, minutes, seconds = [int(p) for p in parts]
        return hours * 3600 + minutes * 60 + seconds
    if len(parts) == 2:
        minutes, seconds = [int(p) for p in parts]
        return minutes * 60 + seconds
    return int(parts[0])


def _duration_in_range(
    duration_seconds: int,
    min_duration_seconds: int = 0,
    max_duration_seconds: Optional[int] = None,
) -> bool:
    if duration_seconds <= 0:
        return True
    if min_duration_seconds > 0 and duration_seconds < min_duration_seconds:
        return False
    if max_duration_seconds is not None and max_duration_seconds > 0 and duration_seconds > max_duration_seconds:
        return False
    return True


def _normalize_model_for_provider(model_name: str, provider: str) -> str:
    model = (model_name or "").strip()
    if provider == "deepseek":
        if model.startswith("deepseek/"):
            model = model.split("/", 1)[1]
        if not model:
            model = "deepseek-chat"
    return model


def _resolve_llm_target(api_key: str, model_name: str) -> tuple[str, str, str]:
    normalized_key = re.sub(r"^Bearer\s+", "", (api_key or "").strip(), flags=re.IGNORECASE)
    model = (model_name or "").strip()

    if normalized_key.startswith("sk-or-"):
        return (
            "https://openrouter.ai/api/v1/chat/completions",
            model or "openai/gpt-4o-mini",
            normalized_key,
        )

    if "deepseek" in model.lower() or normalized_key.startswith("sk-"):
        return (
            "https://api.deepseek.com/chat/completions",
            _normalize_model_for_provider(model, "deepseek"),
            normalized_key,
        )

    return (
        "https://openrouter.ai/api/v1/chat/completions",
        model or "openai/gpt-4o-mini",
        normalized_key,
    )


class FetchAndDeduplicateStep:
    """
        Step 1：按关键词抓取并去重。

        行为约束：
            - 优先读取当前运行目录缓存
            - 有 API Key 时调用 YouTube Data API
            - 失败时返回空列表（不注入占位视频，避免污染后续分析）
    """

    def __init__(self, config: AppConfig, project_root: Path) -> None:
        self.config = config
        self.project_root = project_root

    async def run(self, run_dir: Path) -> Dict[str, List[VideoMetadata]]:
        cache_path = run_dir / "step_01_deduplicated_videos_by_keyword.json"
        if self.config.use_cache and cache_path.exists():
            try:
                with cache_path.open("r", encoding="utf-8") as fp:
                    cached = json.load(fp)
                return {
                    keyword: [_video_meta_from_dict(v) for v in videos]
                    for keyword, videos in cached.items()
                }
            except Exception:
                pass

        needs_youtube_key = any(
            (cfg.platform or "youtube").strip().lower() != "bilibili"
            for cfg in self.config.search_configs.values()
        )
        if needs_youtube_key and not self.config.youtube_api_key:
            print("[WARN] Step1: YOUTUBE_API_KEY 未配置，所有关键词返回空结果。")
            empty = {keyword: [] for keyword in self.config.search_configs.keys()}
            with cache_path.open("w", encoding="utf-8") as fp:
                json.dump(empty, fp, ensure_ascii=False, indent=2)
            return empty

        per_keyword: Dict[str, List[VideoMetadata]] = {}
        dedup_index: Dict[str, VideoMetadata] = {}
        for keyword, search_cfg in self.config.search_configs.items():
            try:
                videos = await self._fetch_keyword_videos(search_cfg)
            except Exception:
                print(f"[WARN] Step1: 关键词 '{keyword}' 抓取异常，返回空结果。")
                videos = []
            resolved: List[VideoMetadata] = []
            for item in videos:
                if item.video_id not in dedup_index:
                    dedup_index[item.video_id] = item
                resolved.append(dedup_index[item.video_id])
            per_keyword[keyword] = resolved

        with cache_path.open("w", encoding="utf-8") as fp:
            json.dump(
                {
                    keyword: [_video_meta_to_dict(v) for v in videos]
                    for keyword, videos in per_keyword.items()
                },
                fp,
                ensure_ascii=False,
                indent=2,
            )
        return per_keyword

    async def _fetch_keyword_videos(self, search_config: SearchConfig) -> List[VideoMetadata]:
        platform = (search_config.platform or "youtube").strip().lower()
        if platform == "bilibili":
            return await asyncio.to_thread(self._fetch_keyword_videos_bilibili, search_config)
        return await asyncio.to_thread(self._fetch_keyword_videos_via_requests, search_config)

    def _fetch_keyword_videos_bilibili(self, search_config: SearchConfig) -> List[VideoMetadata]:
        url = "https://api.bilibili.com/x/web-interface/search/type"
        max_results = min(max(1, search_config.max_results), 50)
        cutoff_epoch: Optional[int] = None
        if isinstance(search_config.days, int) and search_config.days > 0:
            cutoff_epoch = int((datetime.now(timezone.utc) - timedelta(days=search_config.days)).timestamp())

        sort_raw = (search_config.sort_order or "viewCount").strip().lower()
        bili_order = "totalrank"
        if sort_raw in {"date", "publishedat", "published_at", "pubdate"}:
            bili_order = "pubdate"
        elif sort_raw in {"viewcount", "views", "click"}:
            bili_order = "click"
        elif sort_raw in {"relevance", "totalrank"}:
            bili_order = "totalrank"

        headers = {
            "User-Agent": (
                "Mozilla/5.0 (Windows NT 10.0; Win64; x64) "
                "AppleWebKit/537.36 (KHTML, like Gecko) "
                "Chrome/122.0.0.0 Safari/537.36"
            ),
            "Referer": "https://search.bilibili.com/",
            "Origin": "https://search.bilibili.com",
            "Cookie": f"buvid3={uuid.uuid4()}",
        }

        out: List[VideoMetadata] = []
        max_pages = 5
        for page in range(1, max_pages + 1):
            params = {
                "search_type": "video",
                "keyword": search_config.keyword,
                "page": page,
                "order": bili_order,
            }

            try:
                resp = requests.get(url, params=params, timeout=20, headers=headers)
                if resp.status_code != 200:
                    print(
                        f"[WARN] Step1: bilibili-search 状态码 {resp.status_code}，关键词 '{search_config.keyword}' 返回空结果。"
                    )
                    return out
                payload = resp.json()
            except Exception:
                return out

            if payload.get("code") != 0:
                return out

            result = payload.get("data", {}).get("result", [])
            if not isinstance(result, list) or not result:
                break

            added_this_page = 0
            for item in result:
                if len(out) >= max_results:
                    break

                bvid = str(item.get("bvid") or "").strip()
                aid = str(item.get("aid") or "").strip()
                video_id = bvid or aid
                if not video_id:
                    continue

                published_epoch = _safe_int(item.get("pubdate", 0))
                if cutoff_epoch and published_epoch > 0 and published_epoch < cutoff_epoch:
                    continue
                if published_epoch > 0:
                    published_at = datetime.fromtimestamp(
                        published_epoch, tz=timezone.utc
                    ).isoformat()
                else:
                    published_at = _iso_now()

                title = _strip_html_tags(str(item.get("title", "")))
                description = _strip_html_tags(str(item.get("description", "")))
                author = str(item.get("author") or item.get("up_name") or "")
                play = _safe_int(item.get("play", 0))
                comments = _safe_int(item.get("video_review", 0))
                duration_seconds = _parse_bilibili_duration_to_seconds(str(item.get("duration", "")))
                if not _duration_in_range(
                    duration_seconds,
                    search_config.min_duration_seconds,
                    search_config.max_duration_seconds,
                ):
                    continue
                pic = str(item.get("pic") or "")
                if pic.startswith("//"):
                    pic = f"https:{pic}"

                video_url = (
                    f"https://www.bilibili.com/video/{bvid}"
                    if bvid
                    else f"https://www.bilibili.com/video/av{aid}"
                )

                out.append(
                    VideoMetadata(
                        video_id=video_id,
                        title=title,
                        description=description,
                        channel_title=author,
                        published_at=published_at,
                        views=play,
                        likes=0,
                        comments_count=comments,
                        duration_seconds=duration_seconds,
                        thumbnail_url=pic,
                        video_url=video_url,
                    )
                )
                added_this_page += 1

            if len(out) >= max_results:
                break

            if cutoff_epoch and added_this_page == 0:
                break

        if cutoff_epoch:
            out.sort(key=lambda m: m.published_at, reverse=True)
        else:
            out.sort(key=lambda m: m.views, reverse=True)
        return out

    def _fetch_keyword_videos_via_requests(self, search_config: SearchConfig) -> List[VideoMetadata]:
        published_after: Optional[str] = None
        if isinstance(search_config.days, int) and search_config.days > 0:
            published_after = (
                datetime.now(timezone.utc) - timedelta(days=search_config.days)
            ).strftime("%Y-%m-%dT%H:%M:%SZ")

        search_url = "https://www.googleapis.com/youtube/v3/search"
        search_params = {
            "key": self.config.youtube_api_key,
            "part": "snippet",
            "q": search_config.keyword,
            "type": "video",
            "maxResults": min(max(1, search_config.max_results), 50),
            "order": search_config.sort_order or "viewCount",
        }
        if published_after:
            search_params["publishedAfter"] = published_after

        try:
            search_resp = requests.get(search_url, params=search_params, timeout=20)
            if search_resp.status_code != 200:
                print(
                    f"[WARN] Step1: requests-search 状态码 {search_resp.status_code}，关键词 '{search_config.keyword}' 返回空结果。"
                )
                return []
            payload = search_resp.json()
        except Exception:
            return []

        items = payload.get("items", []) if isinstance(payload, dict) else []
        video_ids = [
            item.get("id", {}).get("videoId")
            for item in items
            if item.get("id", {}).get("videoId")
        ]
        if not video_ids:
            return []

        videos_url = "https://www.googleapis.com/youtube/v3/videos"
        details_params = {
            "key": self.config.youtube_api_key,
            "part": "snippet,statistics,contentDetails",
            "id": ",".join(video_ids),
            "maxResults": min(50, len(video_ids)),
        }

        try:
            details_resp = requests.get(videos_url, params=details_params, timeout=20)
            if details_resp.status_code != 200:
                print(
                    f"[WARN] Step1: requests-videos 状态码 {details_resp.status_code}，关键词 '{search_config.keyword}' 返回空结果。"
                )
                return []
            details = details_resp.json()
        except Exception:
            return []

        out: List[VideoMetadata] = []
        for item in details.get("items", []) if isinstance(details, dict) else []:
            snippet = item.get("snippet", {})
            stats = item.get("statistics", {})
            content = item.get("contentDetails", {})
            vid = item.get("id")
            if not vid:
                continue
            thumbnails = snippet.get("thumbnails", {})
            thumb = (
                thumbnails.get("high", {}).get("url")
                or thumbnails.get("medium", {}).get("url")
                or thumbnails.get("default", {}).get("url")
                or ""
            )
            out.append(
                VideoMetadata(
                    video_id=str(vid),
                    title=str(snippet.get("title", "")),
                    description=str(snippet.get("description", "")),
                    channel_title=str(snippet.get("channelTitle", "")),
                    published_at=str(snippet.get("publishedAt", "")),
                    views=_safe_int(stats.get("viewCount", 0)),
                    likes=_safe_int(stats.get("likeCount", 0)),
                    comments_count=_safe_int(stats.get("commentCount", 0)),
                    duration_seconds=_parse_iso8601_duration_to_seconds(
                        str(content.get("duration", ""))
                    ),
                    thumbnail_url=thumb,
                    video_url=f"https://www.youtube.com/watch?v={vid}",
                )
            )
        out = [
            item
            for item in out
            if _duration_in_range(
                item.duration_seconds,
                search_config.min_duration_seconds,
                search_config.max_duration_seconds,
            )
        ]
        sort_raw = (search_config.sort_order or "viewCount").strip().lower()
        if sort_raw in {"date", "publishedat", "published_at"}:
            out.sort(key=lambda m: m.published_at, reverse=True)
        elif sort_raw in {"viewcount", "views"}:
            out.sort(key=lambda m: m.views, reverse=True)
        return out


class ProcessVideosStep:
    """
    Step 2：视频处理（音频下载与转写）。

    支持按 config.max_workers 控制并发度。
    """

    def __init__(self, config: AppConfig, project_root: Path) -> None:
        self.config = config
        self.project_root = project_root
        self._whisper_model = None

    async def run(
        self, run_dir: Path, per_keyword_videos: Dict[str, List[VideoMetadata]]
    ) -> Dict[str, List[ProcessedVideo]]:
        step_cache = run_dir / "step_02_processed_videos_by_keyword.json"
        if self.config.use_cache and step_cache.exists():
            try:
                with step_cache.open("r", encoding="utf-8") as fp:
                    cached = json.load(fp)
                return {
                    keyword: [_processed_video_from_dict(v) for v in videos]
                    for keyword, videos in cached.items()
                }
            except Exception:
                pass

        per_keyword_processed: Dict[str, List[ProcessedVideo]] = {}
        worker_count = max(1, self.config.max_workers)
        semaphore = asyncio.Semaphore(worker_count)

        async def process_with_limit(video: VideoMetadata) -> ProcessedVideo:
            async with semaphore:
                return await self._process_single_video(run_dir, video)

        for kw, vids in per_keyword_videos.items():
            selected = self._select_videos_for_processing(kw, vids)
            keyword_result: List[ProcessedVideo] = []
            pending_indices: List[int] = []
            pending_tasks: List[asyncio.Task[ProcessedVideo]] = []

            for idx, video in enumerate(vids):
                if video.video_id not in selected:
                    keyword_result.append(
                        ProcessedVideo(
                            metadata=video,
                            transcript=None,
                            audio_path=None,
                            processing_status="skipped",
                            error_message="Not selected by analysis_depth / limit",
                        )
                    )
                    continue

                keyword_result.append(
                    ProcessedVideo(
                        metadata=video,
                        transcript=None,
                        audio_path=None,
                        processing_status="pending",
                    )
                )
                pending_indices.append(idx)
                pending_tasks.append(asyncio.create_task(process_with_limit(video)))

            if pending_tasks:
                done_items = await asyncio.gather(*pending_tasks, return_exceptions=True)
                for idx, done in zip(pending_indices, done_items):
                    if isinstance(done, Exception):
                        src = vids[idx]
                        keyword_result[idx] = ProcessedVideo(
                            metadata=src,
                            transcript=None,
                            audio_path=None,
                            processing_status="failed",
                            error_message=f"processing failed: {done}",
                        )
                    else:
                        keyword_result[idx] = done

            per_keyword_processed[kw] = keyword_result

        with step_cache.open("w", encoding="utf-8") as fp:
            json.dump(
                {
                    keyword: [_processed_video_to_dict(v) for v in videos]
                    for keyword, videos in per_keyword_processed.items()
                },
                fp,
                ensure_ascii=False,
                indent=2,
            )
        return per_keyword_processed

    def _select_videos_for_processing(
        self, keyword: str, videos: List[VideoMetadata]
    ) -> set[str]:
        search_cfg = self.config.search_configs.get(keyword)
        if not search_cfg:
            return set()
        if search_cfg.analysis_depth <= 0:
            return set()

        ordered = sorted(videos, key=lambda v: v.views, reverse=True)
        if search_cfg.keyword_type == "competitor":
            limit = self.config.competitor_analysis_limit
        else:
            limit = self.config.main_analysis_limit
        if search_cfg.analysis_depth >= 2:
            limit = max(limit, len(ordered))
        return {v.video_id for v in ordered[: max(0, limit)]}

    async def _process_single_video(self, run_dir: Path, video: VideoMetadata) -> ProcessedVideo:
        cache_dir = run_dir / "processed_video_cache"
        cache_dir.mkdir(parents=True, exist_ok=True)
        cache_path = cache_dir / f"{video.video_id}.json"

        if self.config.use_cache and cache_path.exists():
            try:
                with cache_path.open("r", encoding="utf-8") as fp:
                    return _processed_video_from_dict(json.load(fp))
            except Exception:
                pass

        if (
            self.config.max_audio_length_seconds > 0
            and video.duration_seconds > self.config.max_audio_length_seconds
        ):
            out = ProcessedVideo(
                metadata=video,
                transcript=None,
                audio_path=None,
                processing_status="skipped",
                error_message=(
                    f"Video too long ({video.duration_seconds}s > "
                    f"{self.config.max_audio_length_seconds}s)"
                ),
            )
            with cache_path.open("w", encoding="utf-8") as fp:
                json.dump(_processed_video_to_dict(out), fp, ensure_ascii=False, indent=2)
            return out

        if not self.config.enable_audio_download:
            out = ProcessedVideo(
                metadata=video,
                transcript=None,
                audio_path=None,
                processing_status="metadata_only",
                error_message="ENABLE_AUDIO_DOWNLOAD is false",
            )
            with cache_path.open("w", encoding="utf-8") as fp:
                json.dump(_processed_video_to_dict(out), fp, ensure_ascii=False, indent=2)
            return out

        try:
            audio_path = await asyncio.to_thread(self._download_audio, run_dir, video)
        except Exception as exc:
            out = ProcessedVideo(
                metadata=video,
                transcript=None,
                audio_path=None,
                processing_status="metadata_only",
                error_message=f"download failed, fallback to metadata-only: {exc}",
            )
            with cache_path.open("w", encoding="utf-8") as fp:
                json.dump(_processed_video_to_dict(out), fp, ensure_ascii=False, indent=2)
            return out

        transcript: Optional[TranscriptResult] = None
        status = "downloaded"
        error_message: Optional[str] = None
        if self.config.enable_transcription:
            try:
                transcript = await asyncio.to_thread(self._transcribe_audio, audio_path)
                status = "transcribed"
            except Exception as exc:
                status = "partial"
                error_message = f"transcription failed: {exc}"

        out = ProcessedVideo(
            metadata=video,
            transcript=transcript,
            audio_path=audio_path,
            processing_status=status,
            error_message=error_message,
        )
        with cache_path.open("w", encoding="utf-8") as fp:
            json.dump(_processed_video_to_dict(out), fp, ensure_ascii=False, indent=2)
        return out

    def _download_audio(self, run_dir: Path, video: VideoMetadata) -> Path:
        from yt_dlp import YoutubeDL

        audio_dir = run_dir / "audio"
        audio_dir.mkdir(parents=True, exist_ok=True)

        output_tpl = str(audio_dir / f"{video.video_id}.%(ext)s")
        ydl_opts = {
            "format": "bestaudio/best",
            "outtmpl": output_tpl,
            "noplaylist": True,
            "quiet": True,
            "no_warnings": True,
            "socket_timeout": 12,
            "retries": 1,
            "extractor_retries": 1,
        }
        ffmpeg_ok = bool(shutil.which("ffmpeg")) and bool(shutil.which("ffprobe"))
        if ffmpeg_ok:
            ydl_opts["postprocessors"] = [
                {
                    "key": "FFmpegExtractAudio",
                    "preferredcodec": "mp3",
                    "preferredquality": "192",
                }
            ]
        with YoutubeDL(ydl_opts) as ydl:
            ydl.download([video.video_url])

        target = audio_dir / f"{video.video_id}.mp3"
        if target.exists():
            return target
        fallback = list(audio_dir.glob(f"{video.video_id}.*"))
        if fallback:
            return fallback[0]
        raise RuntimeError("audio output not found")

    def _transcribe_audio(self, audio_path: Path) -> TranscriptResult:
        from faster_whisper import WhisperModel

        if self._whisper_model is None:
            os.environ.setdefault("HF_HUB_DISABLE_SYMLINKS_WARNING", "1")
            compute_type = (os.getenv("WHISPER_COMPUTE_TYPE") or "int8").strip() or "int8"
            model_cache_dir = self.project_root / "models" / "faster-whisper"
            model_cache_dir.mkdir(parents=True, exist_ok=True)
            self._whisper_model = WhisperModel(
                self.config.whisper_model_size,
                device="cpu",
                compute_type=compute_type,
                download_root=str(model_cache_dir),
            )

        segments, info = self._whisper_model.transcribe(str(audio_path))
        text_parts: List[str] = []
        segment_count = 0
        for segment in segments:
            segment_count += 1
            text_parts.append(segment.text.strip())

        return TranscriptResult(
            text="\n".join(part for part in text_parts if part),
            language=str(getattr(info, "language", "unknown") or "unknown"),
            segment_count=segment_count,
        )


class VideoAnalysisStep:
    """
    Step 3：视频分析与摘要生成。

    支持按 config.max_workers 控制并发度。
    """

    def __init__(self, config: AppConfig, project_root: Path) -> None:
        self.config = config
        self.project_root = project_root

    async def run(
        self, run_dir: Path, per_keyword_processed: Dict[str, List[ProcessedVideo]]
    ) -> Dict[str, List[AnalyzedVideo]]:
        step_cache = run_dir / "step_03_analyzed_videos_by_keyword.json"
        if self.config.use_cache and step_cache.exists():
            try:
                with step_cache.open("r", encoding="utf-8") as fp:
                    cached = json.load(fp)
                return {
                    keyword: [_analyzed_video_from_dict(v) for v in videos]
                    for keyword, videos in cached.items()
                }
            except Exception:
                pass

        per_keyword_analyzed: Dict[str, List[AnalyzedVideo]] = {}
        worker_count = max(1, self.config.max_workers)
        semaphore = asyncio.Semaphore(worker_count)

        async def analyze_with_limit(item: ProcessedVideo) -> AnalyzedVideo:
            async with semaphore:
                return await self._analyze_video(item)

        for kw, pvs in per_keyword_processed.items():
            tasks = [asyncio.create_task(analyze_with_limit(pv)) for pv in pvs]
            raw_results = await asyncio.gather(*tasks, return_exceptions=True)
            analyzed_items: List[AnalyzedVideo] = []
            for pv, result in zip(pvs, raw_results):
                if isinstance(result, Exception):
                    analyzed_items.append(
                        AnalyzedVideo(
                            processed_video=pv,
                            analysis_type="skipped",
                            audience_sentiment_score=0.0,
                            kol_potential_score=0.0,
                            content_quality_score=0.0,
                            summary=f"analysis failed: {result}",
                        )
                    )
                else:
                    analyzed_items.append(result)
            per_keyword_analyzed[kw] = analyzed_items

        with step_cache.open("w", encoding="utf-8") as fp:
            json.dump(
                {
                    keyword: [_analyzed_video_to_dict(v) for v in videos]
                    for keyword, videos in per_keyword_analyzed.items()
                },
                fp,
                ensure_ascii=False,
                indent=2,
            )
        return per_keyword_analyzed

    async def _analyze_video(self, processed_video: ProcessedVideo) -> AnalyzedVideo:
        meta = processed_video.metadata

        if processed_video.processing_status == "failed":
            return AnalyzedVideo(
                processed_video=processed_video,
                analysis_type="skipped",
                audience_sentiment_score=0.0,
                kol_potential_score=0.0,
                content_quality_score=0.0,
                summary=processed_video.error_message or "Processing failed",
            )

        analysis_type = "full" if processed_video.transcript and processed_video.transcript.text else "simple"

        views = max(1, meta.views)
        engagement_ratio = (meta.likes + meta.comments_count * 2) / views
        engagement_component = min(35.0, engagement_ratio * 420.0)
        popularity_component = min(30.0, math.log10(views + 10) * 8.0)
        transcript_component = 0.0
        sentiment_component = 50.0

        transcript_text = processed_video.transcript.text if processed_video.transcript else ""
        if transcript_text:
            token_count = len(transcript_text.split())
            transcript_component = min(20.0, token_count / 40.0)
            sentiment_component = self._estimate_sentiment_from_text(transcript_text)
        else:
            sentiment_component = 55.0 if meta.likes >= meta.comments_count else 45.0

        content_quality_score = _clamp_score(40.0 + engagement_component + transcript_component)
        audience_sentiment_score = _clamp_score(sentiment_component + engagement_component / 4.0)
        kol_potential_score = _clamp_score(
            35.0 + popularity_component + engagement_component / 2.0 + transcript_component / 2.0
        )

        summary = self._build_summary(meta, content_quality_score, audience_sentiment_score)
        if transcript_text and self.config.enable_llm and self.config.openrouter_api_key:
            llm_summary = await self._try_llm_summary(meta, transcript_text)
            if llm_summary:
                summary = llm_summary

        return AnalyzedVideo(
            processed_video=processed_video,
            analysis_type=analysis_type,
            audience_sentiment_score=audience_sentiment_score,
            kol_potential_score=kol_potential_score,
            content_quality_score=content_quality_score,
            summary=summary,
        )

    def _estimate_sentiment_from_text(self, text: str) -> float:
        positive = {"good", "great", "love", "best", "awesome", "helpful", "赞", "喜欢", "推荐", "优秀"}
        negative = {"bad", "hate", "worst", "boring", "awful", "垃圾", "差", "失望", "无聊"}
        words = re.findall(r"[\w\u4e00-\u9fff]+", text.lower())
        if not words:
            return 50.0
        pos = sum(1 for w in words if w in positive)
        neg = sum(1 for w in words if w in negative)
        balance = (pos - neg) / max(1, pos + neg)
        return _clamp_score(55.0 + balance * 30.0)

    def _build_summary(self, meta: VideoMetadata, quality: float, sentiment: float) -> str:
        trend = "表现强势" if quality >= 75 else "表现中等" if quality >= 55 else "表现偏弱"
        audience = "受众反馈积极" if sentiment >= 70 else "受众反馈中性" if sentiment >= 50 else "受众反馈偏负面"
        return f"《{meta.title}》{trend}，{audience}。"

    async def _try_llm_summary(self, meta: VideoMetadata, transcript_text: str) -> Optional[str]:
        prompt = (
            "请基于以下YouTube视频信息，给出一段不超过120字的中文分析摘要。"
            f"\n标题: {meta.title}"
            f"\n频道: {meta.channel_title}"
            f"\n观看: {meta.views}, 点赞: {meta.likes}, 评论: {meta.comments_count}"
        )
        if transcript_text:
            prompt += f"\n转写片段: {transcript_text[:1200]}"

        url, model_name, api_key = _resolve_llm_target(
            self.config.openrouter_api_key or "",
            self.config.openrouter_model,
        )
        headers = {
            "Authorization": f"Bearer {api_key}",
            "Content-Type": "application/json",
        }
        payload = {
            "model": model_name,
            "messages": [
                {"role": "system", "content": "你是严谨的YouTube内容分析助手。"},
                {"role": "user", "content": prompt},
            ],
            "temperature": 0.2,
            "max_tokens": 180,
        }

        try:
            async with httpx.AsyncClient(timeout=25.0) as client:
                resp = await client.post(url, headers=headers, json=payload)
            if resp.status_code != 200:
                return None
            data = resp.json()
            choices = data.get("choices", [])
            if not choices:
                return None
            content = choices[0].get("message", {}).get("content")
            if not isinstance(content, str):
                return None
            return content.strip()
        except Exception:
            return None


class AggregateAnalysisStep:
    """
    Step 4：聚合分析。

    输出关键词级 AggregatedAnalysis，包含均值分、Top 视频和基础洞察。
    """

    def __init__(self, config: AppConfig, project_root: Path) -> None:
        self.config = config
        self.project_root = project_root

    @staticmethod
    def _extract_json_object(text: str) -> Optional[Dict[str, Any]]:
        if not isinstance(text, str):
            return None
        start = text.find("{")
        end = text.rfind("}")
        if start < 0 or end <= start:
            return None
        try:
            parsed = json.loads(text[start : end + 1])
            if isinstance(parsed, dict):
                return parsed
            return None
        except Exception:
            return None

    async def _call_aggregate_llm(
        self,
        model_name: str,
        keyword: str,
        average_scores: Dict[str, float],
        top_context: str,
    ) -> Optional[Dict[str, str]]:
        if not self.config.openrouter_api_key:
            return None

        system_prompt = (
            "你是资深YouTube内容策略分析师。"
            "请严格输出JSON对象，不要输出额外文本。"
        )
        user_prompt = (
            "请基于关键词聚合数据，输出3个中文字段："
            "content_summary、comments_summary、sentiment_overview。"
            "\n要求：每个字段30-120字，聚焦可执行洞察。"
            f"\n关键词: {keyword}"
            f"\n平均分: {json.dumps(average_scores, ensure_ascii=False)}"
            f"\nTop视频样本:\n{top_context}"
            "\n仅返回如下格式JSON："
            '{"content_summary":"...","comments_summary":"...","sentiment_overview":"..."}'
        )

        url, resolved_model, api_key = _resolve_llm_target(
            self.config.openrouter_api_key or "",
            model_name,
        )

        payload = {
            "model": resolved_model,
            "messages": [
                {"role": "system", "content": system_prompt},
                {"role": "user", "content": user_prompt},
            ],
            "temperature": 0.2,
            "max_tokens": 380,
        }
        headers = {
            "Authorization": f"Bearer {api_key}",
            "Content-Type": "application/json",
        }

        try:
            async with httpx.AsyncClient(timeout=35.0) as client:
                resp = await client.post(
                    url,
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
            raw = self._extract_json_object(str(content or ""))
            if not raw:
                return None

            out = {
                "content_summary": str(raw.get("content_summary", "")).strip(),
                "comments_summary": str(raw.get("comments_summary", "")).strip(),
                "sentiment_overview": str(raw.get("sentiment_overview", "")).strip(),
            }
            if not all(out.values()):
                return None
            return out
        except Exception:
            return None

    async def _build_llm_insights(
        self,
        keyword: str,
        average_scores: Dict[str, float],
        ranked: List[AnalyzedVideo],
    ) -> Optional[Dict[str, str]]:
        models = self.config.aggregate_llm_models or []
        if not models:
            return None

        top_lines: List[str] = []
        for item in ranked[:5]:
            meta = item.processed_video.metadata
            top_lines.append(
                f"- 标题: {meta.title} | 观看:{meta.views} | 点赞:{meta.likes} | 评论:{meta.comments_count}"
            )
        top_context = "\n".join(top_lines)

        tasks = [
            asyncio.create_task(
                self._call_aggregate_llm(
                    model_name=model,
                    keyword=keyword,
                    average_scores=average_scores,
                    top_context=top_context,
                )
            )
            for model in models
        ]
        results = await asyncio.gather(*tasks, return_exceptions=True)

        for result in results:
            if isinstance(result, dict) and all(
                isinstance(result.get(k), str) and result.get(k).strip()
                for k in ("content_summary", "comments_summary", "sentiment_overview")
            ):
                return result
        return None

    async def run(
        self, run_dir: Path, per_keyword_analyzed: Dict[str, List[AnalyzedVideo]]
    ) -> Dict[str, AggregatedAnalysis]:
        step_cache = run_dir / "step_04_aggregated_results.json"
        if self.config.use_cache and step_cache.exists():
            try:
                with step_cache.open("r", encoding="utf-8") as fp:
                    raw = json.load(fp)
                restored: Dict[str, AggregatedAnalysis] = {}
                for keyword, payload in raw.items():
                    avg = payload.get("average_scores", {})
                    restored[keyword] = AggregatedAnalysis(
                        keyword=keyword,
                        search_config=self.config.search_configs[keyword],
                        videos=[_analyzed_video_from_dict(v) for v in payload.get("videos", [])],
                        generated_at=_to_datetime_utc(str(payload.get("generated_at", _iso_now()))),
                        video_count=_safe_int(payload.get("video_count", 0)),
                        average_scores={
                            "audience_sentiment_score": float(avg.get("audience_sentiment_score", 0.0)),
                            "kol_potential_score": float(avg.get("kol_potential_score", 0.0)),
                            "content_quality_score": float(avg.get("content_quality_score", 0.0)),
                        },
                        top_video_ids=[str(v) for v in payload.get("top_video_ids", [])],
                        insights={
                            "content_summary": str(payload.get("insights", {}).get("content_summary", "")),
                            "comments_summary": str(payload.get("insights", {}).get("comments_summary", "")),
                            "sentiment_overview": str(payload.get("insights", {}).get("sentiment_overview", "")),
                        },
                    )
                return restored
            except Exception:
                pass

        aggregated: Dict[str, AggregatedAnalysis] = {}
        now = datetime.now()
        for kw, analyzed_list in per_keyword_analyzed.items():
            valid_scores = [a for a in analyzed_list if a.analysis_type != "skipped"]
            if not valid_scores:
                valid_scores = analyzed_list

            scores_a = [a.audience_sentiment_score for a in valid_scores]
            scores_k = [a.kol_potential_score for a in valid_scores]
            scores_c = [a.content_quality_score for a in valid_scores]
            average_scores = {
                "audience_sentiment_score": round(sum(scores_a) / max(1, len(scores_a)), 2),
                "kol_potential_score": round(sum(scores_k) / max(1, len(scores_k)), 2),
                "content_quality_score": round(sum(scores_c) / max(1, len(scores_c)), 2),
            }

            ranked = sorted(
                analyzed_list,
                key=lambda a: a.processed_video.metadata.views,
                reverse=True,
            )
            top_video_ids = [a.processed_video.metadata.video_id for a in ranked[:3]]
            top_titles = [a.processed_video.metadata.title for a in ranked[:3] if a.processed_video.metadata.title]

            if average_scores["content_quality_score"] >= 75:
                content_tone = "整体内容质量较高"
            elif average_scores["content_quality_score"] >= 55:
                content_tone = "内容质量处于中等水平"
            else:
                content_tone = "内容质量偏弱，建议重点优化"

            if average_scores["audience_sentiment_score"] >= 70:
                sentiment_overview = "受众反馈整体积极"
            elif average_scores["audience_sentiment_score"] >= 50:
                sentiment_overview = "受众反馈整体中性"
            else:
                sentiment_overview = "受众反馈偏负面，建议回看评论争议点"

            comments_summary = (
                "建议优先分析高评论视频中的争议主题，并在开头30秒强化价值承诺。"
                if average_scores["audience_sentiment_score"] < 60
                else "建议复用高互动视频的话题结构，并持续跟踪评论中的需求关键词。"
            )

            content_summary = (
                f"关键词「{kw}」下代表性视频包括：{'、'.join(top_titles)}；{content_tone}。"
                if top_titles
                else f"关键词「{kw}」暂无可用视频。"
            )

            insights = {
                "content_summary": content_summary,
                "comments_summary": comments_summary,
                "sentiment_overview": sentiment_overview,
            }

            if self.config.enable_llm and self.config.openrouter_api_key:
                llm_insights = await self._build_llm_insights(
                    keyword=kw,
                    average_scores=average_scores,
                    ranked=ranked,
                )
                if llm_insights:
                    insights = llm_insights

            aggregated[kw] = AggregatedAnalysis(
                keyword=kw,
                search_config=self.config.search_configs[kw],
                videos=analyzed_list,
                generated_at=now,
                video_count=len(analyzed_list),
                average_scores=average_scores,
                top_video_ids=top_video_ids,
                insights=insights,
            )

        with step_cache.open("w", encoding="utf-8") as fp:
            json.dump(
                {
                    keyword: {
                        "generated_at": item.generated_at.isoformat(),
                        "video_count": item.video_count,
                        "average_scores": item.average_scores,
                        "top_video_ids": item.top_video_ids,
                        "insights": item.insights,
                        "videos": [_analyzed_video_to_dict(v) for v in item.videos],
                    }
                    for keyword, item in aggregated.items()
                },
                fp,
                ensure_ascii=False,
                indent=2,
            )
        return aggregated


class GenerateReportStep:
    """
    Step 5：报告生成。

    接收聚合结果，生成符合 Electron 前端预期结构的 analysis_data 字典。
    """

    def __init__(self, config: AppConfig, project_root: Path) -> None:
        self.config = config
        self.project_root = project_root

    async def run(
        self, run_dir: Path, aggregated: Dict[str, AggregatedAnalysis]
    ) -> Dict:
        step_cache = run_dir / "step_05_analysis_data.json"
        if self.config.use_cache and step_cache.exists():
            try:
                with step_cache.open("r", encoding="utf-8") as fp:
                    return json.load(fp)
            except Exception:
                pass

        keywords_block: Dict[str, Dict] = {}
        for kw, agg in aggregated.items():
            analyzed_list = agg.videos
            if not analyzed_list:
                continue
            avg_scores = agg.average_scores

            ranked = sorted(
                analyzed_list,
                key=lambda a: a.processed_video.metadata.views,
                reverse=True,
            )

            videos_json = []
            for idx, a in enumerate(ranked, start=1):
                m = a.processed_video.metadata
                videos_json.append(
                    {
                        "rank": idx,
                        "video_id": m.video_id,
                        "title": m.title,
                        "description": m.description,
                        "channel_title": m.channel_title,
                        "published_at": m.published_at,
                        "views": m.views,
                        "likes": m.likes,
                        "comments_count": m.comments_count,
                        "duration_seconds": m.duration_seconds,
                        "thumbnail_url": m.thumbnail_url,
                        "video_url": m.video_url,
                        "audience_sentiment_score": a.audience_sentiment_score,
                        "kol_potential_score": a.kol_potential_score,
                        "content_quality_score": a.content_quality_score,
                        "analysis_type": a.analysis_type,
                        "analysis_summary": a.summary,
                        "processing_status": a.processed_video.processing_status,
                        "processing_error": a.processed_video.error_message,
                        "transcript": (
                            a.processed_video.transcript.text if a.processed_video.transcript else ""
                        ),
                    }
                )

            insights = agg.insights or {}
            content_summary = insights.get("content_summary") or f"关键词「{kw}」暂无内容摘要。"
            comments_summary = insights.get("comments_summary") or "暂无评论洞察。"
            sentiment_overview = insights.get("sentiment_overview") or "暂无情感概览。"

            keywords_block[kw] = {
                "search_config": {
                    "keyword": agg.search_config.keyword,
                    "platform": agg.search_config.platform,
                    "keyword_type": agg.search_config.keyword_type,
                    "days": agg.search_config.days,
                    "time_range": agg.search_config.time_range,
                    "max_results": agg.search_config.max_results,
                    "analysis_depth": agg.search_config.analysis_depth,
                    "sort_order": agg.search_config.sort_order,
                },
                "video_count": agg.video_count,
                "average_scores": avg_scores,
                "top_videos": videos_json,
                "videos": videos_json,
                "insights": {
                    "content_summary": content_summary,
                    "comments_summary": comments_summary,
                    "sentiment_overview": sentiment_overview,
                },
            }

        now_str = datetime.now().strftime("%Y-%m-%d %H:%M:%S")
        result = {
            "meta": {
                "generated_at": now_str,
                "main_keyword": self.config.main_keyword,
                "competitor_keywords": self.config.competitor_keywords,
            },
            "keywords": keywords_block,
        }
        with step_cache.open("w", encoding="utf-8") as fp:
            json.dump(result, fp, ensure_ascii=False, indent=2)
        return result

