"""Amounts of money, as they are read from a file and written for a person."""
from decimal import Decimal, InvalidOperation

CENT = Decimal("0.01")


def parse_amount(text: str) -> Decimal:
    """The amount a field holds, such as "12.50" or "-3", exactly. Raises ValueError for anything else."""
    cleaned = text.strip()
    try:
        value = Decimal(cleaned)
    except InvalidOperation:
        raise ValueError(f"Bad amount: {cleaned}") from None
    if not value.is_finite() or value.as_tuple().exponent < -2:
        raise ValueError(f"Bad amount: {cleaned}")
    return value


def format_amount(value) -> str:
    """An amount as a person reads it: two decimals, and a minus sign for a refund."""
    amount = (value if isinstance(value, Decimal) else Decimal(str(value))).quantize(CENT)
    sign = "-" if amount < 0 else ""
    return f"{sign}{abs(amount):.2f}"
