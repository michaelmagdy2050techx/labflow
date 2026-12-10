import { QueryProvider } from "@/components/query-provider";

export const metadata = { title: "سجّل معملك" };

export default function RegisterLayout({ children }: { children: React.ReactNode }) {
  return <QueryProvider>{children}</QueryProvider>;
}
