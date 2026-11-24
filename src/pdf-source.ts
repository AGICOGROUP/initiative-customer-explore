export async function readPdfText(data: Buffer, url: URL, signal: AbortSignal) {
  signal.throwIfAborted();
  const { getDocument } = await import("pdfjs-dist/legacy/build/pdf.mjs");
  const loading = getDocument({
    data: new Uint8Array(data),
    useSystemFonts: false,
    verbosity: 0,
  });
  const abort = () => void loading.destroy().catch(() => {});
  signal.addEventListener("abort", abort, { once: true });
  try {
    signal.throwIfAborted();
    const pdf = await loading.promise;
    const explicit = /(?:^#|&)page=(\d+)/i.exec(url.hash);
    const start = explicit ? Number(explicit[1]) : 1;
    const end = explicit ? start : Math.min(pdf.numPages, 120);
    if (start < 1 || end > pdf.numPages) throw Error("PDF 页码超出范围");
    const text: string[] = [];
    for (let i = start; i <= end; i++) {
      signal.throwIfAborted();
      const page = await pdf.getPage(i);
      const content = await page.getTextContent();
      text.push(
        content.items.map((item) => ("str" in item ? item.str : "")).join(" "),
      );
      page.cleanup();
    }
    const joined = text.join("\n").trim();
    if (!joined) throw Error("PDF 无可核对的文本层");
    return joined;
  } finally {
    signal.removeEventListener("abort", abort);
    await loading.destroy().catch(() => {});
  }
}
