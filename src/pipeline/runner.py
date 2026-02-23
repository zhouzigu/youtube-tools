from __future__ import annotations

import json
from dataclasses import asdict
from datetime import datetime
from pathlib import Path
from typing import Dict, List

from src.config.app_config import AppConfig
from src.pipeline.steps import FetchAndDeduplicateStep, GenerateReportStep, ProcessVideosStep, VideoAnalysisStep, AggregateAnalysisStep


class PipelineRunner:
    """
    Very small end‑to‑end pipeline that mimics the structure described in 功能文档.md
    but currently uses in‑memory dummy data.
    """

    def __init__(self, config: AppConfig, project_root: Path) -> None:
        self.config = config
        self.project_root = project_root

    async def run(self) -> Path:
        timestamp = datetime.now().strftime("%Y%m%d_%H%M%S")
        run_dir = self.config.output_root / timestamp
        run_dir.mkdir(parents=True, exist_ok=True)

        # Step 1: fetch & deduplicate
        step1 = FetchAndDeduplicateStep(config=self.config, project_root=self.project_root)
        per_keyword_videos = await step1.run(run_dir=run_dir)

        # Step 2: process videos
        step2 = ProcessVideosStep(config=self.config, project_root=self.project_root)
        per_keyword_processed = await step2.run(
            run_dir=run_dir, per_keyword_videos=per_keyword_videos
        )

        # Step 3: analyze videos
        step3 = VideoAnalysisStep(config=self.config, project_root=self.project_root)
        per_keyword_analyzed = await step3.run(
            run_dir=run_dir, per_keyword_processed=per_keyword_processed
        )

        # Step 4: aggregate analysis
        step4 = AggregateAnalysisStep(config=self.config, project_root=self.project_root)
        aggregated = await step4.run(run_dir=run_dir, per_keyword_analyzed=per_keyword_analyzed)

        # Step 5: generate final report JSON
        step5 = GenerateReportStep(config=self.config, project_root=self.project_root)
        analysis_data = await step5.run(run_dir=run_dir, aggregated=aggregated)

        out_path = run_dir / "analysis_data.json"
        with out_path.open("w", encoding="utf-8") as f:
            json.dump(analysis_data, f, ensure_ascii=False, indent=2)

        return out_path