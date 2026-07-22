import type { Metadata } from "next";
import { NavigationLoadingProvider } from "@/components/NavigationLoadingProvider";
import "./globals.css";

const basePath = (process.env.NEXT_PUBLIC_BASE_PATH ?? "").replace(/\/$/, "");
const siteUrl = new URL(
  (process.env.NEXT_PUBLIC_SITE_URL ??
    "http://localhost:3000/").replace(/\/?$/, "/"),
);
// Use a new, absolute filename so social crawlers do not reuse the old card.
const socialImageUrl = new URL("og-share-113.png", siteUrl).toString();
const faviconPath = `${basePath}/favicon.svg`;

export const metadata: Metadata = {
  metadataBase: siteUrl,
  title: "113 申請入學一階落點查詢｜逐關倍率篩選",
  description:
    "輸入學測級分，以 113 學年度官方通過倍率篩選最低級分逐關回測，查看可能通過與接近的校系。",
  openGraph: {
    title: "113 申請入學一階落點查詢",
    description: "每一關都算清楚，看看你離目標校系有多近。",
    locale: "zh_TW",
    type: "website",
    images: [
      {
        url: socialImageUrl,
        width: 1536,
        height: 1024,
        alt: "113 申請入學一階落點查詢｜倍率篩選回測工具",
      },
    ],
  },
  twitter: {
    card: "summary_large_image",
    title: "113 申請入學一階落點查詢",
    description: "官方資料逐關回測，找出可能通過與最接近的校系。",
    images: [socialImageUrl],
  },
  icons: {
    icon: faviconPath,
    shortcut: faviconPath,
  },
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="zh-Hant">
      <body>
        <NavigationLoadingProvider>{children}</NavigationLoadingProvider>
      </body>
    </html>
  );
}
