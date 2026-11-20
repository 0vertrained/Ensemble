import os
import subprocess
import sys
import tempfile
import unittest


def run(*args):
    return subprocess.run([sys.executable, "-m", "expenses", *args], capture_output=True, text=True)


class CommandLineTest(unittest.TestCase):
    def setUp(self):
        handle, self.path = tempfile.mkstemp(suffix=".csv")
        with os.fdopen(handle, "w", encoding="utf-8") as file:
            file.write("# March\n2026-03-04,12.50,food,lunch\n\n2026-03-05,7.25,Food,coffee\n2026-03-05,20,books,a novel\n")

    def tearDown(self):
        os.remove(self.path)

    def test_total(self):
        self.assertEqual(run("total", self.path).stdout, "39.75\n")
        self.assertEqual(run("total", self.path, "food").stdout, "19.75\n")

    def test_summary(self):
        self.assertEqual(run("summary", self.path).stdout, "books 20.00\nfood 19.75\n")

    def test_a_bad_file_says_which_line(self):
        with open(self.path, "a", encoding="utf-8") as file:
            file.write("2026-03-06,lots,food\n")
        result = run("total", self.path)
        self.assertEqual(result.returncode, 1)
        self.assertEqual(result.stderr, "Line 6: Bad amount: lots\n")

    def test_usage(self):
        self.assertEqual(run().returncode, 2)
        self.assertEqual(run("spend", self.path).returncode, 2)
