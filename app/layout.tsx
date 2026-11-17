import "./style.css";
export const metadata = {
  title: "AGICO · 客户研究工作台",
  description: "深入研究，可靠建档",
};
export default function Layout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="zh-CN">
      <body>{children}</body>
    </html>
  );
}
