"""The iOS launch check screenshots the phone's own display when a simulator has two.

GitHub's Xcode 27 image picked "iPhone Duo on iOS 27.2" on 2026-12-31: the app launched,
then `simctl io screenshot` refused with "Cannot choose between 2 displays" and the check
failed with no screenshot. scripts/mobile/primary_display.sh reads the refusal's list and
names the display marked exactly "(primary)"; "(primary-1)" is the second screen.
"""

import subprocess
import sys
from pathlib import Path

import pytest

SCRIPT = Path(__file__).resolve().parents[2] / "scripts" / "mobile" / "primary_display.sh"

pytestmark = [
    pytest.mark.skipif(
        not SCRIPT.exists(), reason=f"{SCRIPT} not in this build context (backend-only CI image)"
    ),
    # The script runs only in the iOS job, on a macOS runner. On the Windows runner `bash`
    # exited non-zero with no output on a Windows path (2026-12-31), so there it would
    # test the runner's bash, not the script. Linux and macOS run it.
    pytest.mark.skipif(sys.platform == "win32", reason="runs only on the macOS iOS runner"),
]

# Verbatim from the failed run (52904872656), indentation included.
TWO_DISPLAYS = """Detected file type from extension: PNG
An error was encountered processing the command (domain=NSPOSIXErrorDomain, code=22):
Cannot choose between 2 displays. Specify one with --display:
    --display=3  LCD-1 (primary-1) 2007x2853
    --display=1  LCD (primary) 1398x2034
Invalid argument
"""


def _primary(tmp_path: Path, text: str) -> str:
    err = tmp_path / "screenshot.err"
    err.write_text(text)
    done = subprocess.run(["bash", str(SCRIPT), str(err)], capture_output=True, text=True)
    assert done.returncode == 0, done.stderr
    return done.stdout.strip()


def test_the_display_marked_primary_is_chosen_over_the_second_screen(tmp_path: Path) -> None:
    assert _primary(tmp_path, TWO_DISPLAYS) == "1"


def test_an_unrelated_screenshot_error_names_no_display(tmp_path: Path) -> None:
    assert _primary(tmp_path, "Invalid device state\n") == ""
