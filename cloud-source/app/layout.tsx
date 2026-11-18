import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "AGICO · 云端客户研究工作台",
  description: "云端客户调查、可追溯档案与卡片清单",
  icons: {
    icon: "/favicon.svg",
    shortcut: "/favicon.svg",
  },
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="zh-CN">
      <body className="antialiased">{children}</body>
    </html>
  );
}
