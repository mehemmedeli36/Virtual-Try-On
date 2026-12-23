import type { Metadata } from "next";
import Link from "next/link";
import "./globals.css";

export const metadata: Metadata = {
  title: "Try-On Lab",
  description: "Virtual try-on AI modellərini müqayisə etmək üçün test meydançası",
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="az">
      <body>
        <header className="topbar">
          <span className="brand">Try-On Lab</span>
          <nav>
            <Link href="/">Sına</Link>
            <Link href="/outfit">Kombin</Link>
            <Link href="/results">Nəticələr</Link>
          </nav>
        </header>
        {children}
      </body>
    </html>
  );
}
