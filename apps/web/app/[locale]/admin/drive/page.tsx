import { getLocale } from "next-intl/server";
import { AdminDrivePanel } from "@/components/admin-drive-panel";
import { adminDriveCopy } from "@/lib/admin-drive-copy";

export default async function AdminDrivePage() {
  const copy = adminDriveCopy(await getLocale());
  return <main className="admin-page"><p className="text-sm font-semibold tracking-[.14em] text-[var(--teal)]">GOOGLE DRIVE</p><h1 className="mt-2 text-3xl font-bold md:text-4xl">{copy.title}</h1><p className="mt-3 max-w-3xl leading-7 text-[var(--muted)]">{copy.description}</p><AdminDrivePanel /></main>;
}
