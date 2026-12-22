import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "Statement Parser",
  description: "Turn bank statement PDFs into checked transactions.",
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
