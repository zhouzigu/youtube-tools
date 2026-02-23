from __future__ import annotations

from dataclasses import dataclass, field
from pathlib import Path
from typing import Dict, List, Optional
import json
import os

from dotenv import load_dotenv


@dataclass
class SearchConfig:
    keyword: str
    platform: str = "youtube"  # "youtube" or "bilibili"
    keyword_type: str = "main"  # "main" or "competitor"
    days: Optional[int] = 7
    time_range: str = "1w"
    max_results: int = 50
    analysis_depth: int = 1  # 0/1/2 as described in the doc
    sort_order: str = "viewCount"
    min_duration_seconds: int = 0
    max_duration_seconds: Optional[int] = None


TIME_RANGE_TO_DAYS: Dict[str, Optional[int]] = {
    "all": None,
    "1y": 365,
    "6m": 180,
    "1m": 30,
    "1w": 7,
    "1d": 1,
}


def _normalize_time_range(raw: object) -> str:
    if not isinstance(raw, str):
        return "1w"
    value = raw.strip().lower()
    if value in TIME_RANGE_TO_DAYS:
        return value
    return "1w"


@dataclass
class AppConfig:
    # Basic
    main_keyword: str
    competitor_keywords: List[str] = field(default_factory=list)
    search_configs: Dict[str, SearchConfig] = field(default_factory=dict)

    # Output / paths
    output_root: Path = Path("results")

    # API / model settings
    youtube_api_key: Optional[str] = None
    openrouter_api_key: Optional[str] = None
    openrouter_model: str = "openai/gpt-4o-mini"
    aggregate_llm_models: List[str] = field(
        default_factory=lambda: [
            "deepseek/deepseek-chat",
            "qwen/qwen-2.5-72b-instruct",
            "openai/gpt-4o-mini",
        ]
    )

    # Pipeline tuning
    main_analysis_limit: int = 5
    competitor_analysis_limit: int = 3
    max_audio_length_seconds: int = 1800
    max_workers: int = 3

    # Processing flags
    enable_transcription: bool = False
    enable_audio_download: bool = False
    whisper_model_size: str = "small"
    enable_llm: bool = False

    # Cache / runtime flags
    use_cache: bool = True


def _env_bool(name: str, default: bool) -> bool:
    raw = os.getenv(name)
    if raw is None:
        return default
    return raw.strip().lower() in {"1", "true", "yes", "on"}


def _env_int(name: str, default: int) -> int:
    raw = os.getenv(name)
    if raw is None:
        return default
    try:
        return int(raw)
    except ValueError:
        return default


def _build_search_configs(
    main_keyword: str,
    competitor_keywords: List[str],
    time_range: str,
    platform: str = "youtube",
    main_max_results: int = 5,
    competitor_max_results: int = 5,
    sort_order: str = "viewCount",
    min_duration_seconds: int = 0,
    max_duration_seconds: Optional[int] = None,
) -> Dict[str, SearchConfig]:
    days = TIME_RANGE_TO_DAYS[time_range]
    search_configs: Dict[str, SearchConfig] = {
        main_keyword: SearchConfig(
            keyword=main_keyword,
            platform=platform,
            keyword_type="main",
            days=days,
            time_range=time_range,
            max_results=main_max_results,
            analysis_depth=1,
            sort_order=sort_order,
            min_duration_seconds=max(0, int(min_duration_seconds or 0)),
            max_duration_seconds=(
                None
                if max_duration_seconds is None or int(max_duration_seconds) <= 0
                else int(max_duration_seconds)
            ),
        )
    }
    for kw in competitor_keywords:
        search_configs[kw] = SearchConfig(
            keyword=kw,
            platform=platform,
            keyword_type="competitor",
            days=days,
            time_range=time_range,
            max_results=competitor_max_results,
            analysis_depth=1,
            sort_order=sort_order,
            min_duration_seconds=max(0, int(min_duration_seconds or 0)),
            max_duration_seconds=(
                None
                if max_duration_seconds is None or int(max_duration_seconds) <= 0
                else int(max_duration_seconds)
            ),
        )
    return search_configs


def _env_csv(name: str, default: List[str]) -> List[str]:
    raw = os.getenv(name)
    if raw is None:
        return list(default)
    values = [part.strip() for part in raw.split(",") if part.strip()]
    return values if values else list(default)


def load_app_config(project_root: Path) -> AppConfig:
    """
    Minimal config loader.

    Priority:
    1) .env + YT_ANALYZER_KEYWORDS_JSON（Electron 运行时传入）
    2) config/keywords_config.json（本地静态配置）
    3) 内置默认配置
    """
    load_dotenv(project_root / ".env")

    youtube_api_key = os.getenv("YOUTUBE_API_KEY")
    openrouter_api_key = os.getenv("OPENROUTER_API_KEY")
    openrouter_model = os.getenv("OPENROUTER_MODEL", "openai/gpt-4o-mini")
    aggregate_llm_models = _env_csv(
        "OPENROUTER_AGGREGATE_MODELS",
        [
            "deepseek/deepseek-chat",
            "qwen/qwen-2.5-72b-instruct",
            "openai/gpt-4o-mini",
        ],
    )

    main_analysis_limit = _env_int("MAIN_ANALYSIS_LIMIT", 5)
    competitor_analysis_limit = _env_int("COMPETITOR_ANALYSIS_LIMIT", 3)
    max_audio_length_seconds = _env_int("MAX_AUDIO_LENGTH_SECONDS", 1800)
    max_workers = _env_int("PIPELINE_MAX_WORKERS", 3)

    enable_transcription = _env_bool("ENABLE_TRANSCRIPTION", False)
    enable_audio_download = _env_bool("ENABLE_AUDIO_DOWNLOAD", False)
    whisper_model_size = os.getenv("WHISPER_MODEL_SIZE", "small")
    enable_llm = _env_bool("ENABLE_LLM", False)
    use_cache = _env_bool("USE_CACHE", True)

    # 优先从环境变量 YT_ANALYZER_KEYWORDS_JSON 中加载关键词配置（由 Electron 传入）
    override_raw = os.getenv("YT_ANALYZER_KEYWORDS_JSON")
    if override_raw:
        try:
            payload = json.loads(override_raw)
            main_keyword = (
                payload.get("mainKeyword")
                or payload.get("main_keyword")
                or "test keyword"
            )
            time_range = _normalize_time_range(payload.get("timeRange") or payload.get("time_range"))
            competitor_keywords: List[str] = [kw for kw in list(
                payload.get("competitorKeywords")
                or payload.get("competitor_keywords")
                or []
            ) if isinstance(kw, str) and kw.strip()]
            platform = str(payload.get("platform") or "youtube").strip().lower()
            if platform not in {"youtube", "bilibili"}:
                platform = "youtube"
            main_max_results = 5
            competitor_max_results = 5
            sort_order = str(payload.get("sortOrder") or payload.get("sort_order") or "viewCount").strip() or "viewCount"
            min_duration_seconds = 0
            max_duration_seconds: Optional[int] = None
            try:
                main_max_results = max(1, int(payload.get("mainMaxResults", payload.get("main_max_results", 5)) or 5))
            except Exception:
                main_max_results = 5
            try:
                competitor_max_results = max(1, int(payload.get("competitorMaxResults", payload.get("competitor_max_results", 5)) or 5))
            except Exception:
                competitor_max_results = 5
            try:
                min_duration_seconds = max(0, int(payload.get("minDurationSeconds", payload.get("min_duration_seconds", 0)) or 0))
            except Exception:
                min_duration_seconds = 0
            raw_max_duration = 0
            try:
                raw_max_duration = int(payload.get("maxDurationSeconds", payload.get("max_duration_seconds", 0)) or 0)
                max_duration_seconds = raw_max_duration if raw_max_duration > 0 else None
            except Exception:
                max_duration_seconds = None
            has_max_duration_override = (
                "maxDurationSeconds" in payload or "max_duration_seconds" in payload
            )
            effective_max_audio_length_seconds = (
                raw_max_duration if has_max_duration_override else max_audio_length_seconds
            )
            search_configs = _build_search_configs(
                main_keyword=main_keyword,
                competitor_keywords=competitor_keywords,
                time_range=time_range,
                platform=platform,
                main_max_results=main_max_results,
                competitor_max_results=competitor_max_results,
                sort_order=sort_order,
                min_duration_seconds=min_duration_seconds,
                max_duration_seconds=max_duration_seconds,
            )

            return AppConfig(
                main_keyword=main_keyword,
                competitor_keywords=competitor_keywords,
                search_configs=search_configs,
                output_root=project_root / "results",
                youtube_api_key=youtube_api_key,
                openrouter_api_key=openrouter_api_key,
                openrouter_model=openrouter_model,
                aggregate_llm_models=aggregate_llm_models,
                main_analysis_limit=main_analysis_limit,
                competitor_analysis_limit=competitor_analysis_limit,
                max_audio_length_seconds=effective_max_audio_length_seconds,
                max_workers=max_workers,
                enable_transcription=enable_transcription,
                enable_audio_download=enable_audio_download,
                whisper_model_size=whisper_model_size,
                enable_llm=enable_llm,
                use_cache=use_cache,
            )
        except Exception:
            # 如果解析失败则退回默认配置，避免整个管道崩溃
            pass

    config_file = project_root / "config" / "keywords_config.json"
    if config_file.exists():
        try:
            with config_file.open("r", encoding="utf-8") as fp:
                payload = json.load(fp)

            main_keyword = str(payload.get("main_keyword") or payload.get("mainKeyword") or "").strip()
            if not main_keyword:
                main_keyword = "test keyword"

            competitor_keywords: List[str] = [
                kw.strip()
                for kw in (payload.get("competitor_keywords") or payload.get("competitorKeywords") or [])
                if isinstance(kw, str) and kw.strip()
            ]
            time_range = _normalize_time_range(payload.get("time_range") or payload.get("timeRange"))
            platform = str(payload.get("platform") or "youtube").strip().lower()
            if platform not in {"youtube", "bilibili"}:
                platform = "youtube"
            main_max_results = _env_int(
                "MAIN_MAX_RESULTS",
                int(payload.get("main_max_results", payload.get("max_results", 5)) or 5),
            )
            competitor_max_results = _env_int(
                "COMPETITOR_MAX_RESULTS",
                int(payload.get("competitor_max_results", payload.get("max_results", 5)) or 5),
            )
            sort_order = str(payload.get("sort_order", payload.get("sortOrder", "viewCount")) or "viewCount").strip() or "viewCount"
            try:
                min_duration_seconds = max(0, int(payload.get("min_duration_seconds", payload.get("minDurationSeconds", 0)) or 0))
            except Exception:
                min_duration_seconds = 0
            raw_max_duration = 0
            try:
                raw_max_duration = int(payload.get("max_duration_seconds", payload.get("maxDurationSeconds", 0)) or 0)
                max_duration_seconds = raw_max_duration if raw_max_duration > 0 else None
            except Exception:
                max_duration_seconds = None
            has_max_duration_override = (
                "max_duration_seconds" in payload or "maxDurationSeconds" in payload
            )
            effective_max_audio_length_seconds = (
                raw_max_duration if has_max_duration_override else max_audio_length_seconds
            )

            search_configs = _build_search_configs(
                main_keyword=main_keyword,
                competitor_keywords=competitor_keywords,
                time_range=time_range,
                platform=platform,
                main_max_results=max(1, main_max_results),
                competitor_max_results=max(1, competitor_max_results),
                sort_order=sort_order,
                min_duration_seconds=min_duration_seconds,
                max_duration_seconds=max_duration_seconds,
            )

            return AppConfig(
                main_keyword=main_keyword,
                competitor_keywords=competitor_keywords,
                search_configs=search_configs,
                output_root=project_root / "results",
                youtube_api_key=youtube_api_key,
                openrouter_api_key=openrouter_api_key,
                openrouter_model=openrouter_model,
                aggregate_llm_models=aggregate_llm_models,
                main_analysis_limit=main_analysis_limit,
                competitor_analysis_limit=competitor_analysis_limit,
                max_audio_length_seconds=effective_max_audio_length_seconds,
                max_workers=max_workers,
                enable_transcription=enable_transcription,
                enable_audio_download=enable_audio_download,
                whisper_model_size=whisper_model_size,
                enable_llm=enable_llm,
                use_cache=use_cache,
            )
        except Exception:
            pass

    # 默认示例配置，确保在不传入任何参数时也能跑通一遍
    main_keyword = "test keyword"
    competitor_keywords: List[str] = []

    search_configs = _build_search_configs(
        main_keyword=main_keyword,
        competitor_keywords=competitor_keywords,
        time_range="1w",
        platform="youtube",
        main_max_results=5,
        competitor_max_results=5,
        sort_order="viewCount",
        min_duration_seconds=0,
        max_duration_seconds=None,
    )

    return AppConfig(
        main_keyword=main_keyword,
        competitor_keywords=competitor_keywords,
        search_configs=search_configs,
        output_root=project_root / "results",
        youtube_api_key=youtube_api_key,
        openrouter_api_key=openrouter_api_key,
        openrouter_model=openrouter_model,
        aggregate_llm_models=aggregate_llm_models,
        main_analysis_limit=main_analysis_limit,
        competitor_analysis_limit=competitor_analysis_limit,
        max_audio_length_seconds=max_audio_length_seconds,
        max_workers=max_workers,
        enable_transcription=enable_transcription,
        enable_audio_download=enable_audio_download,
        whisper_model_size=whisper_model_size,
        enable_llm=enable_llm,
        use_cache=use_cache,
    )

