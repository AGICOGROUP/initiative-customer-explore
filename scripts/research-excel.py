"""Compatibility entry point for the current customer research workbook."""
from pathlib import Path
from runpy import run_path


if __name__ == "__main__":
    run_path(str(Path(__file__).with_name("research-workbook.py")), run_name="__main__")
