"""Extract public SNIC plant rows from HTML supplied by the Node reader."""

import json
import re
import sys

from scrapling import Selector


def plant_rows(html):
    page = Selector(html)
    for block in page.css(".accordion-item"):
        heading = block.css("button[data-bs-target]").first
        if heading is None:
            continue
        anchor = heading.attrib.get("data-bs-target", "")
        if not re.fullmatch(r"#[A-Za-z][\w-]*", anchor, re.ASCII):
            continue
        body = block.css(anchor + " .accordion-body").first
        if body is None:
            continue
        brand = " ".join(heading.text.split())
        for line in body.xpath("./text()").getall():
            quote = " ".join(line.split())
            if re.fullmatch(r".+?\s*[–—-]\s*[A-Z]{2}\s*[–—-]\s*(?:MOAGEM|INTEGRADA)", quote, re.I):
                yield {"label": brand, "anchor": anchor, "quote": quote}


if __name__ == "__main__":
    html = sys.stdin.buffer.read(512 * 1024 + 1)
    if len(html) > 512 * 1024:
        raise ValueError("SNIC page exceeds input limit")
    sys.stdout.write(json.dumps(list(plant_rows(html.decode("utf-8")))))
