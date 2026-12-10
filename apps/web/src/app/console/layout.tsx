import { QueryProvider } from "@/components/query-provider";

export const metadata = { title: { default: "لوحة المنصة", template: "%s · لوحة المنصة" }, robots: { index: false } };

export default function ConsoleRoot({ children }: { children: React.ReactNode }) {
  return <QueryProvider>{children}</QueryProvider>;
}
