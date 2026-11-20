"""A ledger of expenses: one entry a line, as date,amount,category,note."""
from dataclasses import dataclass
from datetime import date

from .money import parse_amount


@dataclass(frozen=True)
class Entry:
    day: date
    amount: float
    category: str
    note: str = ""


def parse_line(line: str) -> Entry:
    """One entry from a line of the file. Raises ValueError, saying what was wrong, for a line that is not one."""
    parts = [part.strip() for part in line.split(",", 3)]
    if len(parts) < 3:
        raise ValueError(f"Bad line: {line.strip()}")
    try:
        day = date.fromisoformat(parts[0])
    except ValueError:
        raise ValueError(f"Bad date: {parts[0]}") from None
    amount = parse_amount(parts[1])
    category = parts[2].lower()
    if not category:
        raise ValueError(f"Bad line: {line.strip()}")
    note = parts[3] if len(parts) > 3 else ""
    return Entry(day, amount, category, note)


class Ledger:
    def __init__(self, entries=()):
        self.entries = list(entries)

    def add(self, entry: Entry) -> None:
        self.entries.append(entry)

    @classmethod
    def load(cls, path: str) -> "Ledger":
        """Every entry in a file. Blank lines and lines that start with # are skipped."""
        ledger = cls()
        with open(path, encoding="utf-8") as file:
            for number, line in enumerate(file, 1):
                if not line.strip() or line.lstrip().startswith("#"):
                    continue
                try:
                    ledger.add(parse_line(line))
                except ValueError as error:
                    raise ValueError(f"Line {number}: {error}") from None
        return ledger

    def total(self, category: str | None = None) -> float:
        """What was spent in all, or in one category."""
        wanted = None if category is None else category.lower()
        return sum(entry.amount for entry in self.entries if wanted is None or entry.category == wanted)

    def by_category(self) -> dict[str, float]:
        """What was spent in each category, in order of the category's name."""
        totals: dict[str, float] = {}
        for entry in self.entries:
            totals[entry.category] = totals.get(entry.category, 0) + entry.amount
        return dict(sorted(totals.items()))

    def in_month(self, month: str) -> "Ledger":
        """The entries of one month, given as 2026-03."""
        return Ledger(entry for entry in self.entries if entry.day.isoformat().startswith(f"{month}-"))
