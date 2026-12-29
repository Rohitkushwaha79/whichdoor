"""Looks for API keys in every file git would include.

Prints only the file, line and kind of key, never the key itself.
Run: python scripts/check_secrets.py
"""

import re
import subprocess
import sys
from pathlib import Path

PATTERNS = {
    "Google key": r"AIza[\w-]{35}|\bAQ\.[\w-]{20,}",
    "Tavily key": r"\btvly-[\w-]{12,}",
    "Secret key (sk-)": r"\bsk-[\w-]{20,}",
    "GitHub token": r"\bgh[pousr]_[A-Za-z0-9]{20,}|\bgithub_pat_\w{20,}",
}

ROOT = Path(__file__).resolve().parent.parent


def real_keys() -> list[str]:
    """The values in your .env file, which must not appear in any other file."""
    env = ROOT / ".env"
    if not env.exists():
        return []
    values = (line.partition("=")[2].strip().strip("\"'") for line in env.read_text(encoding="utf-8").splitlines())
    return [value for value in values if len(value) >= 12]


def files_git_would_include() -> list[str]:
    command = ["git", "ls-files", "--cached", "--others", "--exclude-standard", "-z"]
    output = subprocess.run(command, cwd=ROOT, capture_output=True, check=True).stdout
    return [name for name in output.decode("utf-8").split("\0") if name]


def main() -> int:
    keys = real_keys()
    found = []
    names = [name for name in files_git_would_include() if (ROOT / name).is_file()]
    for name in names:
        text = (ROOT / name).read_text(encoding="utf-8", errors="ignore")
        for number, line in enumerate(text.splitlines(), start=1):
            found += [f"{name}:{number}: {kind}" for kind, pattern in PATTERNS.items() if re.search(pattern, line)]
            if any(key in line for key in keys):
                found.append(f"{name}:{number}: a real value from your .env file")

    if found:
        print("Possible keys found:", *found, sep="\n  ")
        return 1
    print(f"No keys found in {len(names)} files.")
    return 0


if __name__ == "__main__":
    sys.exit(main())
