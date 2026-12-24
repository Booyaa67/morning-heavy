import json
import re
import urllib.request
from pathlib import Path

# Change these for each Book of the Month
GUTENBERG_ID = 4507          # As a Man Thinketh — James Allen
MONTH = "2027-01"
TITLE = "As a Man Thinketh"
AUTHOR = "James Allen"
OUTPUT_FILE = Path(f"botm_{MONTH}.json")


def fetch_gutenberg_text(book_id: int) -> str:
    local = Path(f"/tmp/pg{book_id}.txt")
    if local.exists():
        return local.read_text(encoding="utf-8", errors="replace")
    url = f"https://www.gutenberg.org/cache/epub/{book_id}/pg{book_id}.txt"
    req = urllib.request.Request(url, headers={"User-Agent": "MorningHeavyBOTM/1.0"})
    with urllib.request.urlopen(req, timeout=20) as resp:
        return resp.read().decode("utf-8", errors="replace")


def strip_gutenberg_boilerplate(text: str) -> str:
    start_re = re.compile(r"\*\*\*\s*START OF (?:THE|THIS) PROJECT GUTENBERG EBOOK.*?\*\*\*", re.I)
    end_re = re.compile(r"\*\*\*\s*END OF (?:THE|THIS) PROJECT GUTENBERG EBOOK.*?\*\*\*", re.I)

    start_match = start_re.search(text)
    if start_match:
        text = text[start_match.end():]

    end_match = end_re.search(text)
    if end_match:
        text = text[:end_match.start()]

    return text.strip()


def split_into_paragraphs(text: str) -> list[str]:
    raw_blocks = re.split(r"\r?\n\s*\r?\n", text)
    paragraphs = []
    for block in raw_blocks:
        clean = re.sub(r"\s+", " ", block).strip()
        if clean:
            paragraphs.append(clean)
    return paragraphs


def chunk_into_4_weeks(paragraphs: list[str], month: str) -> list[dict]:
    total_words = sum(len(p.split()) for p in paragraphs)
    target_per_week = total_words / 4

    release_days = [
        (1, f"{month}-01"),
        (2, f"{month}-08"),
        (3, f"{month}-15"),
        (4, f"{month}-22"),
    ]

    weeks = []
    idx = 0
    running_words = 0

    for week_num, release_date in release_days:
        chunk = []
        chunk_words = 0

        if week_num == 4:
            chunk = paragraphs[idx:]
            chunk_words = sum(len(p.split()) for p in chunk)
        else:
            while idx < len(paragraphs):
                p = paragraphs[idx]
                w = len(p.split())
                chunk.append(p)
                chunk_words += w
                running_words += w
                idx += 1
                if running_words >= target_per_week * week_num:
                    break

        weeks.append({
            "week": week_num,
            "releaseDate": release_date,
            "wordCount": chunk_words,
            "text": "\n\n".join(chunk),
        })

    return weeks


def main():
    print(f"Downloading Project Gutenberg ID {GUTENBERG_ID}...")
    raw = fetch_gutenberg_text(GUTENBERG_ID)
    clean_text = strip_gutenberg_boilerplate(raw)
    paragraphs = split_into_paragraphs(clean_text)
    # Drop Gutenberg credit lines and redundant front-matter
    paragraphs = [x for x in paragraphs if not x.lower().startswith("produced by ") and not x.lower().startswith("transcribed by ")]
    skip_exact = {"AS A MAN THINKETH", "BY", "JAMES ALLEN", "Authorized Edition", "New York", "CONTENTS"}
    if TITLE == "As a Man Thinketh":
        for i, para in enumerate(paragraphs):
            if para.startswith("FOREWORD") or para.startswith("The aphorism"):
                paragraphs = paragraphs[i:]
                break
        else:
            paragraphs = [x for x in paragraphs if x not in skip_exact and not x.startswith("Author of ")]
    weeks = chunk_into_4_weeks(paragraphs, MONTH)

    payload = {
        "month": MONTH,
        "title": TITLE,
        "author": AUTHOR,
        "gutenbergId": GUTENBERG_ID,
        "totalWords": sum(w["wordCount"] for w in weeks),
        "weeks": weeks,
    }

    OUTPUT_FILE.write_text(json.dumps(payload, indent=2, ensure_ascii=False), encoding="utf-8")
    print(f"Saved {OUTPUT_FILE} ({payload['totalWords']} words):")
    for w in weeks:
        print(f"  Week {w['week']} ({w['releaseDate']}): {w['wordCount']} words")


if __name__ == "__main__":
    main()
