"use client";

import WorkbenchError from "./error";

export default function GlobalWorkbenchError({ reset }: { reset: () => void }) {
  return (
    <html lang="zh-CN">
      <body><WorkbenchError reset={reset} /></body>
    </html>
  );
}
