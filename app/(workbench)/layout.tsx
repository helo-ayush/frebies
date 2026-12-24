import { AppTheme } from "@/components/shell/AppTheme";
import { WorkbenchShell } from "@/components/shell/WorkbenchShell";

export default function WorkbenchLayout({ children }: { children: React.ReactNode }) {
  return (
    <>
      <AppTheme />
      <WorkbenchShell>{children}</WorkbenchShell>
    </>
  );
}
