import type { Metadata } from 'next';
import './globals.css';

export const metadata: Metadata = {
  title: 'BlenderBuilder AI — Online Lightweight Blender Computer-Use Studio',
  description:
    'Build 3D models with AI controlling Blender inside an isolated Linux Virtual Machine via Vercel AI Gateway (deepseek/deepseek-v4.1-flash-1214) and Blender MCP.',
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
