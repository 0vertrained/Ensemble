"""The command line: python3 -m expenses total FILE [CATEGORY], or summary FILE."""
import sys

from .ledger import Ledger
from .money import format_amount

USAGE = "usage: python3 -m expenses total FILE [CATEGORY] | summary FILE"


def main(argv: list[str]) -> int:
    if len(argv) < 2:
        print(USAGE, file=sys.stderr)
        return 2
    command, path = argv[0], argv[1]
    if command not in ("total", "summary"):
        print(USAGE, file=sys.stderr)
        return 2
    try:
        ledger = Ledger.load(path)
    except (OSError, ValueError) as error:
        print(error, file=sys.stderr)
        return 1
    if command == "total":
        print(format_amount(ledger.total(argv[2] if len(argv) > 2 else None)))
    else:
        for category, amount in ledger.by_category().items():
            print(f"{category} {format_amount(amount)}")
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
