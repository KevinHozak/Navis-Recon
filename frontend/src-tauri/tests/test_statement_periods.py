import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "src"))
from statement_periods import extract


class PrintedDates(unittest.TestCase):
    def test_fidelity(self):
        text = "INVESTMENT REPORT Dec 1, 2025 – Jan 2, 2026 Fidelity Brokerage"
        self.assertEqual(extract(text)["end"], "2026-01-02")
        self.assertIsNone(extract("2025 YEAR-END " + text))
        self.assertIsNone(extract("Fidelity.com Transfer request Jan 2, 2026"))
        t = "Retirement Savings Statement Fidelity Brokerage Statement Period: 01/01/2026 to 01/31/2026"
        self.assertEqual(extract(t+t)["family"], "retirement")
        self.assertIsNone(extract(t+" Statement Period: 01/02/2026 to 01/31/2026"))

    def test_etrade(self):
        t = ("Beginning Total Value (as of 2/1/26) Ending Total Value (as of 3/31/26) "
             "CLIENT STATEMENT For the Period February 1- March 31, 2026 123 - 123456 - E*TRADE")
        self.assertEqual(extract(t)["start"], "2026-02-01")
        self.assertIsNone(extract(t.replace("3/31/26", "3/30/26")))
        self.assertIsNone(extract(t.replace("February", "April")))

    def test_venture(self):
        t = ("Capital One Venture Credit Card | Visa Signature ending in 1234 "
             "Dec 25, 2025 - Jan 24, 2026 | 31 days in Billing Cycle Payment due Feb 19, 2026")
        self.assertEqual(extract(t)["end"], "2026-01-24")
        self.assertIsNone(extract(t.replace("31 days", "29 days")))
        self.assertIsNone(extract("Capital One Venture redeemed miles Jan 1, 2026 - Jan 31, 2026"))


    def test_chase(self):
        t = ("00000001234 CUSTOMER SERVICE INFORMATION chase.com "
             "December 17, 2025 through January 20, 2026 Account Number:")
        self.assertEqual(extract(t), dict(family="checking", account="1234", start="2025-12-17", end="2026-01-20"))
        card = "chase.com Account Number: XXXX XXXX XXXX 0123 Opening/Closing Date 12/07/25 - 01/06/26"
        self.assertEqual(extract(card)["account"], "0123")
        self.assertIsNone(extract(card.replace("Opening/Closing Date", "Payment due")))
        self.assertIsNone(extract(card + " Opening/Closing Date 12/06/25 - 01/06/26"))

    def test_cycle_lengths(self):
        t = "SamsClubCredit.com 31 Day Billing Cycle from 12/27/2025 to 01/26/2026"
        self.assertEqual(extract(t)["family"], "sams")
        self.assertIsNone(extract(t.replace("31 Day", "30 Day")))
        water = "Balance Brought Forward: Water: 10.00 11/25/25 12/30/25 35 Sewer: Total (by due date):"
        self.assertEqual(extract(water)["end"], "2025-12-30")
        self.assertIsNone(extract(water.replace("35 Sewer", "36 Sewer")))

    def test_second_page(self):
        t = "T-Mobile Bill issue date Dec 22, 2025"
        self.assertIsNone(extract(t))
        self.assertEqual(extract(t, "REGULAR CHARGES Dec 23 - Jan 22")["end"], "2026-01-22")
        self.assertIsNone(extract(t, "REGULAR CHARGES Dec 21 - Jan 22"))
        self.assertEqual(extract("FargoND.gov Utility Statement",
                                 "Billing Service Period: 12/29/2025 - 01/27/2026")["family"], "fargo")

    def test_as_of_only(self):
        t = "Statement Date: January 4, 2026 MONTHLY STATEMENT americanhondafinance.com"
        self.assertIsNone(extract(t)["start"])
        self.assertIsNone(extract(t.replace("Statement Date", "Payment Date")))

    def test_bank_holder(self):
        t = ("capitalone.com Richmond, VA 12345 EXAMPLE PERSON 123 Main Street "
             "January 2026 STATEMENT PERIOD Jan 1 - Jan 31, 2026 TOTAL ENDING BALANCE IN ALL ACCOUNTS")
        self.assertNotEqual(extract(t)["account"], extract(t.replace("PERSON", "OTHER"))["account"])
        self.assertIsNone(extract(t.replace("Jan 31", "Jan 30")))
