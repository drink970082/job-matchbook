import type { Metadata } from "next";
import { Archivo } from "next/font/google";
import { Toaster } from "sonner";
import { ThemeProvider } from "@/components/ThemeProvider";
import "./globals.css";

// Self-hosted at build time: the browser never asks Google for it.
const archivo = Archivo({ subsets: ["latin"], axes: ["wdth"], variable: "--font-archivo" });

const SIDEBAR_SCRIPT =
  "try{var s=localStorage.getItem('sidebar');if(s=='collapsed'||s=='expanded')document.documentElement.dataset.sidebar=s}catch(e){}";

export const metadata: Metadata = {
  title: "Job Matchbook",
  description: "Your own job sources, cut down to the postings you can get, with every cut shown.",
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="en" suppressHydrationWarning>
      <body className={`${archivo.variable} font-sans`}>
        {/* The sidebar's stored width, applied before paint so it does not jump (AppShell). */}
        <script dangerouslySetInnerHTML={{ __html: SIDEBAR_SCRIPT }} />
        <ThemeProvider
            attribute="class"
            defaultTheme="system"
            enableSystem
            disableTransitionOnChange
        >
            {children}
            {/* An open dialog turns pointer events off on the body; toasts stay clickable. */}
            <Toaster richColors position="top-right" theme="system" className="pointer-events-auto" />
        </ThemeProvider>
      </body>
    </html>
  );
}
