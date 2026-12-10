type PdfDocument = Awaited<ReturnType<typeof import("pdfjs-dist/legacy/build/pdf.mjs")["getDocument"]>["promise"]>;

async function withPdf<T>(data: Buffer, signal: AbortSignal, read: (pdf: PdfDocument) => Promise<T>) {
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
    return await read(await loading.promise);
  } finally {
    signal.removeEventListener("abort", abort);
    await loading.destroy().catch(() => {});
  }
}

export async function readPdfText(data: Buffer, url: URL, signal: AbortSignal) {
  return withPdf(data, signal, async pdf => {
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
  });
}

export async function readPdfDirectoryPage(data: Buffer, pageNumber: number, signal: AbortSignal) {
  return withPdf(data, signal, async pdf => {
    if (pageNumber < 1 || pageNumber > pdf.numPages) throw Error("PDF 页码超出范围");
    const page = await pdf.getPage(pageNumber);
    const content = await page.getTextContent();
    const lines = new Map<number, { x: number; end: number; text: string }[]>();
    for (const item of content.items) {
      if (!("str" in item) || !item.str.trim()) continue;
      const [x, y] = item.transform.slice(4, 6);
      const key = Math.round(y / 3);
      const row = lines.get(key) ?? [];
      row.push({ x, end: x + item.width, text: item.str.trim() });
      lines.set(key, row);
    }
    const rows = [...lines].sort(([a], [b]) => b - a).map(([, pieces]) => {
      const cells: string[] = [];
      let end = -Infinity;
      for (const piece of pieces.sort((a, b) => a.x - b.x)) {
        if (piece.x - end >= 14) cells.push(piece.text);
        else cells[cells.length - 1] += " " + piece.text;
        end = piece.end;
      }
      return cells;
    });
    page.cleanup();
    return { rows, totalPages: pdf.numPages };
  });
}
