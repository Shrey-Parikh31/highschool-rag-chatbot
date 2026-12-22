"use client";

import dynamic from "next/dynamic";

// The app is not server-rendered, deliberately.
//
// Every piece of it depends on the browser: the theme comes from localStorage,
// the signed-in user from sessionStorage, the open transcript from
// sessionStorage, and the greeting from the reader's own clock. Rendering that
// on the server produces markup that is wrong for this reader and then has to
// be corrected on hydration, which is a flash of the wrong state at best and a
// hydration mismatch at worst. There is nothing to gain either: the page is
// behind a sign-in and has nothing for a crawler to read.
//
// ssr:false says so once, here, instead of every hook in StudyHub having to
// guard its own initialiser against a server that will never use the result.
const StudyHub = dynamic(() => import("@/components/StudyHub"), {
  ssr: false,
  // Matches the page background in both themes, because layout.tsx has already
  // set data-theme by now: an empty box, not a spinner, since this is one
  // module over the network and a spinner would flash for less time than it
  // takes to read.
  loading: () => <div style={{ minHeight: "100vh", background: "var(--bg)" }} />,
});

export default function AppShell() {
  return <StudyHub />;
}
