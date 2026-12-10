"use client";

export default function WorkbenchError({ reset }: { reset: () => void }) {
  return (
    <main>
      <div role="alert" className="error">页面暂时无法显示。</div>
      <button type="button" onClick={reset}>重试</button>
    </main>
  );
}
