"""Amounts of money, as they are read from a file and written for a person."""


def parse_amount(text: str) -> float:
    """The amount a field holds, such as "12.50" or "-3". Raises ValueError for anything else."""
    cleaned = text.strip()
    try:
        value = float(cleaned)
    except ValueError:
        raise ValueError(f"Bad amount: {cleaned}") from None
    if value != value or value in (float("inf"), float("-inf")):
        raise ValueError(f"Bad amount: {cleaned}")
    return value


def format_amount(value: float) -> str:
    """An amount as a person reads it: two decimals, and a minus sign for a refund."""
    sign = "-" if value < 0 else ""
    cents = int(abs(value) * 100)
    return f"{sign}{cents // 100}.{cents % 100:02d}"
