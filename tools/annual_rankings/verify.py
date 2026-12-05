from html.parser import HTMLParser
from pathlib import Path
from urllib.parse import urlsplit
import re

ROOT = Path(__file__).resolve().parents[2]
EXPECTED = {
    "chain_rank": [2026, 2024, 2023, 2022, 2021],
    "supermarket_rank": [2026, 2024, 2023, 2022, 2021, 2020],
    "sichuan_private_rank": [2026, 2025, 2024, 2023, 2022, 2021],
}

class Page(HTMLParser):
    def __init__(self):
        super().__init__()
        self.ids = set()
        self.links = []
    def handle_starttag(self, tag, attrs):
        attrs = dict(attrs)
        if key := attrs.get("id"):
            assert key not in self.ids, key
            self.ids.add(key)
        if tag in {"a", "link"} and (href := attrs.get("href")):
            self.links.append(href)

for slug, years in EXPECTED.items():
    path = ROOT / "tools" / slug / "index.html"
    html = path.read_text(encoding="utf-8")
    page = Page()
    page.feed(html)
    assert f'https://www.linchun.com.cn/tools/{slug}/' in page.links
    if 'aria-labelledby="archive"' in html:
        assert re.findall(r'<li id="edition-(\d+)">', html) == list(map(str, years))
        for year in years:
            assert f"#edition-{year}" in page.links
            data = year - 1 if slug == "sichuan_private_rank" or year == 2026 else year
            published = year if slug == "sichuan_private_rank" or year == 2026 else year + 1
            row = html.split(f'<li id="edition-{year}">')[1].split("</li>")[0]
            assert f"统计 {data} 年" in row and f"发布 {published} 年" in row
            assert 'href="https://' in row
            if slug in {"chain_rank", "supermarket_rank"}:
                assert 'href="https://www.ccfa.org.cn/' in row
    else:
        assert "<table" in html, (slug, "interactive version missing enterprise table")
        assert "<select" in html, (slug, "interactive version missing edition control")
        assert "来源档案" not in html and "历年发布档案" not in html, slug
    for href in page.links:
        url = urlsplit(href)
        if url.scheme:
            assert url.scheme == 'https'
        elif url.path:
            target = ROOT / url.path.lstrip("/") if url.path.startswith("/") else path.parent / url.path
            assert target.exists(), (slug, target)
        else:
            assert url.fragment in page.ids, (slug, href)
    print(f"{slug}: navigation and page structure verified")
