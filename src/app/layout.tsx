import type { Metadata } from 'next';
import './globals.css';

export const metadata: Metadata = {
  title: 'Creative VM Studio — AI Image, Video & 3D Agent',
  description:
    'Autonomous AI creative studio (deepseek/deepseek-v4.1-flash-1214) editing images, videos, and 3D Blender scenes inside an isolated Linux Virtual Machine with MCP, dynamic skills, and iterative multi-turn refinement.',
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="en" className="dark">
      <body className="min-h-screen antialiased selection:bg-orange-500/30 selection:text-orange-200">
        {children}
      </body>
    </html>
  );
}
