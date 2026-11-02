import type { Metadata } from "next";
import { Geist_Mono, Newsreader, Schibsted_Grotesk } from "next/font/google";
import { Nav } from "@/components/nav";
import "./globals.css";

/* Schibsted Grotesk carries the UI and the headings: compact, a little editorial, and with real
   tabular figures for the date, pay and age columns. Newsreader is the reading face, kept for the
   places where the app is prose rather than a table (research write-ups, a top pick's reasoning),
   so "reading" and "scanning" look different. */
const sans = Schibsted_Grotesk({
  variable: "--font-ui-sans",
  subsets: ["latin"],
});

const serif = Newsreader({
  variable: "--font-reading-serif",
  subsets: ["latin"],
  axes: ["opsz"],
});

const geistMono = Geist_Mono({
  variable: "--font-geist-mono",
  subsets: ["latin"],
});

export const metadata: Metadata = {
  title: "AppTrack",
  description: "Personal job-search hub — postings, applications, priorities.",
};

export default function RootLayout({ children }: LayoutProps<"/">) {
  return (
    <html
      lang="en"
      className={`dark ${sans.variable} ${serif.variable} ${geistMono.variable} h-full antialiased`}
    >
      <body className="min-h-full flex flex-col">
        <Nav />
        {children}
      </body>
    </html>
  );
}
