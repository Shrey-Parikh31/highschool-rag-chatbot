import AppShell from "@/components/AppShell";

// A server component that fetches nothing and renders one client boundary. The
// assistant, the staff panel and the sign-in all live in the browser, and no
// document, prompt or credential is read on this side of the line.
export default function Page() {
  return <AppShell />;
}
