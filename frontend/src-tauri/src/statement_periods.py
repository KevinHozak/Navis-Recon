"""Local statement evidence. Only dates and routing hints leave this process."""
import hashlib
import io
import json
import logging
from datetime import datetime, timedelta
from pathlib import Path
import re
import sys


def parse_date(value):
    for fmt in ("%B %d, %Y", "%b %d, %Y", "%m/%d/%Y", "%m/%d/%y"):
        try:
            return datetime.strptime(value, fmt).date()
        except ValueError:
            pass
    raise ValueError("Unsupported date")


def additional_matches(text, second):
    long = r"[A-Za-z]+ \d{1,2}, \d{4}"
    short = r"\d{1,2}/\d{1,2}/\d{2}(?:\d{2})?"
    full = r"\d{1,2}/\d{1,2}/\d{4}"
    span = rf"({short}) *- *({short})\b"
    lower = text.lower()

    def ranges(family, pattern, account="", source=text):
        for a, b in re.findall(pattern, source, re.I):
            yield family, account, parse_date(a), parse_date(b)

    if "chase.com" in lower:
        for account in re.findall(r"^(\d{9,}) CUSTOMER SERVICE INFORMATION", text):
            yield from ranges("checking", rf"({long}) through ({long}) Account Number:", account[-4:])
        for account in re.findall(r"Account Number: XXXX XXXX XXXX (\d{4})\b", text):
            yield from ranges("chasecard", "Opening/Closing Date " + span, account)
        if "mortgage statement" in lower and "statement date amount due payment due" in lower:
            for date in re.findall(rf"www\.chase\.com/ChaseMyHome (?:www\.chase\.com/Mobile )?({full})\b", text, re.I):
                yield "mortgage", "", None, parse_date(date)

    if "capitalone.com" in lower and "total ending balance in all accounts" in lower:
        for holder in re.findall(r"Richmond, VA [\d-]+ (.*?) \d", text):
            token = hashlib.sha256(holder.upper().encode()).hexdigest()[:12]
            for month, a, b in re.findall(rf"([A-Za-z]+ \d{{4}}) STATEMENT PERIOD ([A-Za-z]+ \d{{1,2}}) - ({long})", text):
                end = parse_date(b)
                start = parse_date(f"{a}, {end.year}")
                if start == end.replace(day=1) and end.strftime("%B %Y") == month and (end + timedelta(days=1)).day == 1:
                    yield "bank", token, start, end

    for domain, family in (("amazon.syf.com", "amazon"), ("samsclubcredit.com", "sams")):
        if domain in lower:
            for days, a, b in re.findall(rf"(\d{{2}}) Day Billing Cycle from ({full}) to ({full})\b", text, re.I):
                start, end = parse_date(a), parse_date(b)
                if (end-start).days + 1 == int(days) and 20 <= int(days) <= 40:
                    yield family, "", start, end
    if "citi.com" in lower:
        yield from ranges("citi", "Billing Period: " + span)
    if "discover more card ending in" in lower:
        yield from ranges("discover", rf"AS OF {short} ({full}) - ({full})\b")
    if "optum bank" in lower and "hsa cash account" in lower:
        yield from ranges("optum", r"\bPeriod: " + span)
    if "alerus" in lower:
        yield from ranges("alerus", rf"\bPERIOD ({full}) - ({full}) ACCOUNT#", source=text.replace(".", "/"))

    if "balance brought forward:" in lower and "total (by due date):" in lower:
        for a, b, days in re.findall(rf"Water: [\d,.]+ ({short}) ({short}) (\d+) Sewer:", text):
            start, end = parse_date(a), parse_date(b)
            if (end-start).days == int(days):
                yield "water", "", start, end
    if "statement date" in lower:
        for account in re.findall(r"Account Number \d+(\d{4})\b", text):
            for a, b, days in re.findall(rf"kWh Usage *From To Previous Present \d+ ({short}) ({short}) (\d+)\b", text):
                start, end = parse_date(a), parse_date(b)
                if (end-start).days == int(days):
                    yield "electric", account, start, end
    if "fargond.gov" in lower and "utility statement" in lower:
        yield from ranges("fargo", "Billing Service Period: " + span, source=second)
    if "xcelenergy.com" in lower:
        yield from ranges("xcel", r"Natural *Gas Service " + span + r" [\d,.]+ therms")
    if "t-mobile" in lower:
        for date in re.findall(rf"Bill issue date ({long})", text):
            issue = parse_date(date)
            for a, b in re.findall(r"(?:REGULAR CHARGES|bill period) ([A-Za-z]+ \d{1,2}) - ([A-Za-z]+ \d{1,2})\b", second, re.I):
                start = issue + timedelta(days=1)
                end = parse_date(f"{b}, {start.year + (start.month == 12 and b.lower().startswith('jan'))}")
                if parse_date(f"{a}, {start.year}") == start and 27 <= (end-start).days <= 30:
                    yield "mobile", "", start, end
    if "account: ppb" in lower and "fiber modem lease" in lower:
        for a, repeat, b in re.findall(rf"({long}) For ([A-Za-z]+ \d{{1,2}}) - ({long}) STANDARD MONTHLY CHARGES", text):
            start = parse_date(a)
            if parse_date(f"{repeat}, {start.year}") == start:
                yield "fiber", "", start, parse_date(b)
    if "americanhondafinance.com" in lower:
        for date in re.findall(rf"Statement Date: ({long}) MONTHLY STATEMENT", text):
            yield "honda", "", None, parse_date(date)
    if "ebank.bot.com.tw" in lower and "對帳基準日" in text and "chkdate" in lower:
        for date in re.findall(r"\b\d{4}/\d{2}/\d{2}\b", text):
            yield "taiwan", "", None, datetime.strptime(date, "%Y/%m/%d").date()


def normalize(text):
    return " ".join(text.replace("–", "-").replace("—", "-").split())


def extract(text, second=""):
    text = normalize(text)
    matches = set(additional_matches(text, normalize(second)))
    long_date = r"[A-Za-z]+ \d{1,2}, \d{4}"
    numeric = r"\d{1,2}/\d{1,2}/\d{4}"
    if re.search(r"Fidelity Brokerage|Fidelity\.com", text, re.I):
        for start, end in re.findall(rf"^INVESTMENT REPORT ({long_date}) *- *({long_date})\b", text, re.I):
            matches.add(("investment", "", parse_date(start), parse_date(end)))
        if "retirement savings statement" in text.lower():
            for start, end in re.findall(rf"Statement Period: *({numeric}) to ({numeric})\b", text, re.I):
                matches.add(("retirement", "", parse_date(start), parse_date(end)))
    if re.search(r"E\*TRADE\b", text, re.I):
        for month, day, other, last, year, account in re.findall(
            r"CLIENT STATEMENT For the Period ([A-Za-z]+) (\d{1,2}) *- *(?:([A-Za-z]+) )?(\d{1,2}), (\d{4}) \d{3} *- *(\d{6})\b", text, re.I
        ):
            start = parse_date(f"{month} {day}, {year}")
            end = parse_date(f"{other or month} {last}, {year}")
            for label, expected in (("Beginning", start), ("Ending", end)):
                dates = re.findall(label + r" Total Value \(as of ([\d/]+)\)", text, re.I)
                if not dates or any(parse_date(d) != expected for d in dates):
                    return None
            matches.add(("etrade", account[-4:], start, end))
    if re.search(r"Capital *One", text, re.I):
        for product, account, start, end, days in re.findall(
            rf"(Venture|Quicksilver) Credit Card *\| *(?:Visa Signature|World Elite Mastercard) ending in (\d{{4}}) ({long_date}) *- *({long_date}) *\| *(\d+) days in Billing Cycle", text, re.I
        ):
            start, end = parse_date(start), parse_date(end)
            if (end-start).days + 1 != int(days) or not 20 <= int(days) <= 40:
                return None
            matches.add((product.lower(), account, start, end))
    if len(matches) != 1:
        return None
    family, account, start, end = matches.pop()
    if start and not timedelta(0) <= end-start <= timedelta(days=100):
        return None
    return dict(family=family, account=account, start=start.isoformat() if start else None, end=end.isoformat())


def analyze(root, relative):
    from pypdf import PdfReader
    from pypdf.errors import FileNotDecryptedError
    path = root / relative
    if not path.resolve(strict=True).is_relative_to(root) or path.suffix.lower() != ".pdf":
        raise ValueError()
    with path.open("rb") as f:
        raw = f.read(32*1024*1024+1)
    if len(raw) > 32*1024*1024:
        return {"issue": "Size limit"}
    reader = PdfReader(io.BytesIO(raw))
    try:
        first = reader.pages[0].extract_text() or ""
        second = ""
        if re.search(r"FargoND\.gov|T-Mobile", first, re.I) and len(reader.pages) > 1:
            second = reader.pages[1].extract_text() or ""
    except FileNotDecryptedError:
        return {"issue": "Encrypted"}
    period = extract(first, second)
    if period:
        period["digest"] = hashlib.sha256(raw).hexdigest()
    return {"period": period}


if __name__ == "__main__":
    logging.disable(logging.CRITICAL)
    import pypdf
    root = Path(sys.argv[1]).resolve(strict=True)
    for name in sys.argv[2:]:
        try:
            result = analyze(root, name)
        except Exception:
            result = {"issue": "Unreadable or invalid dates"}
        print(json.dumps(result), flush=True)

