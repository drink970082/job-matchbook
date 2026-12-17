import type { Metadata } from "next";
import { Inter } from "next/font/google";
import { Toaster } from "sonner";
import { ThemeProvider } from "@/components/ThemeProvider";
import "./globals.css";

const inter = Inter({ subsets: ["latin"] });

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
      <body className={inter.className}>
        <ThemeProvider
            attribute="class"
            defaultTheme="dark"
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
