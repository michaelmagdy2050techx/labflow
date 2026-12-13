import { QueryProvider } from "@/components/query-provider";
import { BRAND_BOOT, LabBrand } from "./lab-name";

export const metadata = { title: { default: "لوحة المعمل", template: "%s · لوحة المعمل" }, robots: { index: false } };

export default function LabRoot({ children }: { children: React.ReactNode }) {
  return (
    <QueryProvider>
      {/* eslint-disable-next-line react/no-danger -- a fixed snippet, no data from the request */}
      <script dangerouslySetInnerHTML={{ __html: BRAND_BOOT }} />
      <LabBrand />
      {children}
    </QueryProvider>
  );
}
