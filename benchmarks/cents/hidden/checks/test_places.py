import os
import subprocess
import sys
import tempfile
import unittest

from expenses import format_amount, parse_amount, parse_line


class PlacesTest(unittest.TestCase):
    def test_more_than_two_places_is_refused(self):
        for written in ["1.234", "0.001", "-2.505"]:
            with self.assertRaises(ValueError) as caught:
                parse_amount(written)
            self.assertEqual(str(caught.exception), f"Bad amount: {written}")
        with self.assertRaises(ValueError) as caught:
            parse_line("2026-03-01,1.234,food,x")
        self.assertEqual(str(caught.exception), "Bad amount: 1.234")

    def test_two_places_or_fewer_are_taken(self):
        for written, shown in [("1.5", "1.50"), ("1.25", "1.25"), ("7", "7.00"), ("-0.5", "-0.50")]:
            self.assertEqual(format_amount(parse_amount(written)), shown)

    def test_the_command_line_says_which_line(self):
        handle, path = tempfile.mkstemp(suffix=".csv")
        try:
            with os.fdopen(handle, "w", encoding="utf-8") as file:
                file.write("2026-03-01,0.29,food,a\n2026-03-02,1.234,food,b\n")
            result = subprocess.run([sys.executable, "-m", "expenses", "total", path], capture_output=True, text=True)
            self.assertEqual(result.returncode, 1)
            self.assertEqual(result.stderr, "Line 2: Bad amount: 1.234\n")
        finally:
            os.remove(path)
