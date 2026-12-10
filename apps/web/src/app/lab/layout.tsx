import { QueryProvider } from "@/components/query-provider";

export const metadata = { title: { default: "لوحة المعمل", template: "%s · لوحة المعمل" }, robots: { index: false } };

export default function LabRoot({ children }: { children: React.ReactNode }) {
  return <QueryProvider>{children}</QueryProvider>;
}
