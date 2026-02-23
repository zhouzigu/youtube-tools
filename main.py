import asyncio
from pathlib import Path

from src.config.app_config import AppConfig, load_app_config
from src.pipeline.runner import PipelineRunner


async def main() -> None:
    """
    Entry point for the multi-keyword YouTube analysis pipeline.

    For now this is a minimal skeleton that:
    - loads configuration (from env + defaults)
    - creates a results directory
    - runs the 5 pipeline steps in sequence
    """
    project_root = Path(__file__).parent
    config: AppConfig = load_app_config(project_root)

    runner = PipelineRunner(config=config, project_root=project_root)
    analysis_path = await runner.run()

    print(f"analysis_data.json generated at: {analysis_path}")


if __name__ == "__main__":
    asyncio.run(main())

