import os
import subprocess
import sys
import tempfile
import unittest


class CommandLineTest(unittest.TestCase):
    def setUp(self):
        handle, self.path = tempfile.mkstemp(suffix=".csv")
        with os.fdopen(handle, "w", encoding="utf-8") as file:
            file.write("2026-03-01,0.29,food,a\n2026-03-02,0.29,food,b\n2026-03-03,4.35,books,c\n2026-03-04,-1.13,books,refund\n")

    def tearDown(self):
        os.remove(self.path)

    def run_it(self, *args):
        result = subprocess.run([sys.executable, "-m", "expenses", *args], capture_output=True, text=True)
        self.assertEqual(result.returncode, 0, result.stderr)
        return result.stdout

    def test_total(self):
        self.assertEqual(self.run_it("total", self.path, "food"), "0.58\n")
        self.assertEqual(self.run_it("total", self.path), "3.80\n")

    def test_summary(self):
        self.assertEqual(self.run_it("summary", self.path), "books 3.22\nfood 0.58\n")
