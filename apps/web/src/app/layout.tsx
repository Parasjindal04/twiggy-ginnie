import type { Metadata } from 'next';
import './globals.css';

export const metadata: Metadata = {
  title: 'Twiggy Genie — Safe AI Food Ordering',
  description: 'Next.js AI food ordering assistant powered by Vercel AI SDK and MCP.',
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body className="bg-[#FAF8F5] text-stone-900 antialiased">{children}</body>
    </html>
  );
}
