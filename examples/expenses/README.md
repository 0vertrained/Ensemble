# expenses

A small ledger of what was spent, kept as a text file with one entry a line:

```
2026-03-04,12.50,food,lunch with Sam
2026-03-05,-2.50,food,refund
```

The fields are the date, the amount, the category and a note. A line that starts with `#` is a comment.

```
python3 -m expenses total entries.csv          # everything
python3 -m expenses total entries.csv food     # one category
python3 -m expenses summary entries.csv        # each category, in order of its name
```

Run the tests with `python3 -m unittest discover -s tests -t .`. It uses the standard library only.
