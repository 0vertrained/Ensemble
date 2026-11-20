import unittest
from datetime import date

from expenses import Ledger, format_amount, parse_amount, parse_line


class ParseTest(unittest.TestCase):
    def test_a_line_becomes_an_entry(self):
        entry = parse_line("2026-03-04, 12.50, Food, lunch with Sam\n")
        self.assertEqual(entry.day, date(2026, 3, 4))
        self.assertEqual(format_amount(entry.amount), "12.50")
        self.assertEqual(entry.category, "food")
        self.assertEqual(entry.note, "lunch with Sam")

    def test_a_note_may_hold_commas(self):
        self.assertEqual(parse_line("2026-03-04,3,books,one, two").note, "one, two")

    def test_a_bad_line_says_what_was_wrong(self):
        with self.assertRaisesRegex(ValueError, "^Bad date: 2026-13-01$"):
            parse_line("2026-13-01,3,food")
        with self.assertRaisesRegex(ValueError, "^Bad amount: abc$"):
            parse_line("2026-03-01,abc,food")
        with self.assertRaisesRegex(ValueError, "^Bad line: 2026-03-01,3$"):
            parse_line("2026-03-01,3")

    def test_an_amount_is_read_as_written(self):
        self.assertEqual(format_amount(parse_amount(" 7.25 ")), "7.25")
        self.assertEqual(format_amount(parse_amount("-3")), "-3.00")
        with self.assertRaisesRegex(ValueError, "^Bad amount: nan$"):
            parse_amount("nan")


class LedgerTest(unittest.TestCase):
    def setUp(self):
        self.ledger = Ledger(
            parse_line(line)
            for line in [
                "2026-03-04,12.50,food,lunch",
                "2026-03-05,7.25,food,coffee",
                "2026-03-05,20,books,a novel",
                "2026-04-01,-2.50,food,refund",
            ]
        )

    def test_a_total_of_everything_and_of_one_category(self):
        self.assertEqual(format_amount(self.ledger.total()), "37.25")
        self.assertEqual(format_amount(self.ledger.total("FOOD")), "17.25")
        self.assertEqual(format_amount(self.ledger.total("travel")), "0.00")

    def test_each_category_in_order_of_its_name(self):
        summary = {category: format_amount(amount) for category, amount in self.ledger.by_category().items()}
        self.assertEqual(summary, {"books": "20.00", "food": "17.25"})
        self.assertEqual(list(summary), ["books", "food"])

    def test_one_month(self):
        self.assertEqual(format_amount(self.ledger.in_month("2026-03").total()), "39.75")
        self.assertEqual(format_amount(self.ledger.in_month("2026-04").total()), "-2.50")
