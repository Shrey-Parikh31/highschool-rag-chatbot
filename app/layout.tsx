import type { Metadata, Viewport } from "next";
import { Nunito, Fredoka } from "next/font/google";
import "./globals.css";

// Downloaded at build time and served from this origin. The Vite build fetched
// both from fonts.googleapis.com on every visit: a render-blocking third-party
// request, and one that told Google about every child who opened the page.
const body = Nunito({
  subsets: ["latin"],
  weight: ["400", "500", "600", "700", "800"],
  variable: "--font-body",
  display: "swap",
});

const display = Fredoka({
  subsets: ["latin"],
  weight: ["500", "600", "700"],
  variable: "--font-display",
  display: "swap",
});

export const metadata: Metadata = {
  title: "Middletown High Study Hub",
  description: "An AI study assistant for Grade 12, answering only from documents the school has uploaded.",
  icons: { icon: "/cap.svg" },
};

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  // Follows whichever theme the script below resolved, so the browser's own
  // chrome matches the page instead of flashing against it.
  themeColor: [
    { media: "(prefers-color-scheme: light)", color: "#FBF9FF" },
    { media: "(prefers-color-scheme: dark)", color: "#0F0E15" },
  ],
};

// Runs before first paint, so a dark-mode user never gets a white flash.
// StudyHub owns data-theme from mount onwards; this only has to get the first
// frame right, which is why it is a blocking inline script and not an effect.
const THEME_SCRIPT = `try{
  var c = localStorage.getItem('theme') || 'system';
  var dark = c === 'dark' || (c === 'system' && matchMedia('(prefers-color-scheme: dark)').matches);
  document.documentElement.dataset.theme = dark ? 'dark' : 'light';
}catch(e){}`;

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" className={`${body.variable} ${display.variable}`} suppressHydrationWarning>
      <head>
        <script dangerouslySetInnerHTML={{ __html: THEME_SCRIPT }} />
      </head>
      <body>{children}</body>
    </html>
  );
}
