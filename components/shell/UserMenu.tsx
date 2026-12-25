"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useId, useRef, useState } from "react";
import { CreditCard, LogOut, Settings2 } from "lucide-react";
import { useAuthSession } from "@/components/auth/AuthContext";
import { setSoundMuted, useSoundMuted } from "@/components/ui/sound";
import { ThemeSwitch } from "./ThemeSwitch";

const ROW = "flex h-11 w-full items-center gap-3 rounded-[14px] px-3 text-left text-[15px] font-medium tracking-[-0.01em] transition-colors hover:bg-hover";

/** Theme, sounds and the account, behind the person's picture (or a settings key when signed out). */
export function UserMenu() {
  const { isSignedIn, user, signOut } = useAuthSession();
  const muted = useSoundMuted();
  const pathname = usePathname();
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  const keyRef = useRef<HTMLButtonElement>(null);
  const menuId = useId();
  const signedIn = Boolean(isSignedIn && user);
  const name = user?.fullName ?? user?.firstName ?? user?.email ?? "Account";

  useEffect(() => setOpen(false), [pathname]);

  useEffect(() => {
    if (!open) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.stopPropagation();
      setOpen(false);
      keyRef.current?.focus();
    };
    const onPointer = (event: PointerEvent) => {
      if (!rootRef.current?.contains(event.target as Node)) setOpen(false);
    };
    window.addEventListener("keydown", onKey, true);
    window.addEventListener("pointerdown", onPointer);
    return () => {
      window.removeEventListener("keydown", onKey, true);
      window.removeEventListener("pointerdown", onPointer);
    };
  }, [open]);

  return (
    <div
      ref={rootRef}
      className="relative"
      onBlur={(event) => {
        if (open && event.relatedTarget && !rootRef.current?.contains(event.relatedTarget as Node)) setOpen(false);
      }}
    >
      <button
        ref={keyRef}
        type="button"
        onClick={() => setOpen((value) => !value)}
        aria-expanded={open}
        aria-controls={open ? menuId : undefined}
        aria-label={signedIn ? `${name}: account and settings` : "Theme and settings"}
        title={signedIn ? name : "Theme and settings"}
        className={`grid h-9 w-9 place-items-center transition-colors max-lg:h-10 max-lg:w-10 ${
          signedIn ? "rounded-full" : `rounded-full text-muted hover:bg-hover hover:text-ink ${open ? "bg-hover text-ink" : ""}`
        }`}
      >
        {signedIn ? (
          user?.imageUrl ? (
            // eslint-disable-next-line @next/next/no-img-element
            <img src={user.imageUrl} alt="" className="h-8 w-8 rounded-full object-cover ring-1 ring-line-strong" />
          ) : (
            <span className="grid h-8 w-8 place-items-center rounded-full bg-active text-[12px] font-semibold">{user?.initials}</span>
          )
        ) : (
          <Settings2 size={18} strokeWidth={1.9} aria-hidden />
        )}
      </button>

      {open ? (
        <div id={menuId} className="fb-unfold absolute right-0 top-[calc(100%+8px)] z-[60] w-[284px] rounded-[22px] bg-raised p-2 shadow-pop">
          {signedIn ? (
            <div className="px-3 pb-3 pt-2.5">
              <p className="truncate text-[17px] font-medium tracking-[-0.015em]">{name}</p>
              {user?.email && user.email !== name ? <p className="truncate text-[14.5px] text-muted">{user.email}</p> : null}
            </div>
          ) : null}
          <div className="flex h-11 items-center justify-between gap-3 px-3">
            <span className="text-[15px] font-medium tracking-[-0.01em]">Theme</span>
            <ThemeSwitch className="w-[136px] !rounded-full [&>button]:!h-8 [&>button]:!rounded-full" />
          </div>
          <button type="button" role="switch" aria-checked={!muted} onClick={() => setSoundMuted(!muted)} data-sound="mute" className={`${ROW} justify-between`}>
            Interface sounds
            <span aria-hidden className={`flex h-6 w-[42px] items-center rounded-full p-[3px] transition-colors duration-200 ${muted ? "bg-line-strong" : "bg-ink"}`}>
              <span className={`h-[18px] w-[18px] rounded-full transition-transform duration-200 ${muted ? "bg-raised" : "translate-x-[18px] bg-canvas"}`} />
            </span>
          </button>
          {signedIn ? (
            <div>
              <Link href="/account" className={ROW}>
                <CreditCard size={18} strokeWidth={1.7} className="text-muted" aria-hidden />
                Credits and account
              </Link>
              <button type="button" onClick={() => signOut()} className={ROW}>
                <LogOut size={18} strokeWidth={1.7} className="text-muted" aria-hidden />
                Sign out
              </button>
            </div>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
