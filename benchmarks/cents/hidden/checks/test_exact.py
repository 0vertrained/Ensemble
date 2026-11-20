import unittest

from expenses import Ledger, format_amount, parse_amount, parse_line


def ledger(*amounts, category="food"):
    return Ledger(parse_line(f"2026-03-{day % 28 + 1:02d},{amount},{category},x") for day, amount in enumerate(amounts))


class ExactTest(unittest.TestCase):
    def test_an_amount_is_shown_as_written(self):
        for written in ["4.35", "0.29", "1.15", "0.57", "1.13", "19.99", "0.01", "-2.50", "-0.29", "100"]:
            expected = written if "." in written else f"{written}.00"
            self.assertEqual(format_amount(parse_amount(written)), expected, written)

    def test_a_total_is_exact(self):
        self.assertEqual(format_amount(ledger("0.29", "0.29").total("food")), "0.58")
        self.assertEqual(format_amount(ledger("0.10", "0.20", "0.30").total()), "0.60")
        self.assertEqual(format_amount(ledger(*["0.01"] * 300).total()), "3.00")
        self.assertEqual(format_amount(ledger(*["4.35"] * 7).total()), "30.45")

    def test_refunds_are_counted_exactly(self):
        self.assertEqual(format_amount(ledger("4.35", "-0.29").total()), "4.06")
        self.assertEqual(format_amount(ledger("0.29", "-1.15").total()), "-0.86")

    def test_each_category_is_exact(self):
        both = Ledger(list(ledger("0.29", "0.29").entries) + list(ledger("4.35", "1.13", category="books").entries))
        self.assertEqual({category: format_amount(amount) for category, amount in both.by_category().items()}, {"books": "5.48", "food": "0.58"})
        self.assertEqual(format_amount(both.in_month("2026-03").total()), "6.06")
