import type { ButtonHTMLAttributes } from "react";

export type ButtonVariant = "primary" | "secondary" | "ghost" | "accent" | "success";
export type ButtonSize = "sm" | "md" | "lg" | "xl";

const variants: Record<ButtonVariant, string> = {
  primary: "fb-btn",
  secondary: "bg-hover text-ink hover:bg-active active:scale-[0.97]",
  ghost: "text-muted hover:bg-hover hover:text-ink",
  /** Run something. */
  accent: "fb-btn",
  /** Take the finished thing away. */
  success: "fb-btn",
};

const sizes: Record<ButtonSize, string> = {
  sm: "!h-8 !px-3 !text-[13px]",
  md: "!h-9 !px-3.5 text-[13.5px]",
  lg: "!h-11 !px-4 !text-[14px]",
  xl: "!h-12 !px-5 !text-[14.5px]",
};

/** Soft round buttons. The one main run / download button is `.fb-run` in the tool kit. */
export function buttonClasses(
  variant: ButtonVariant = "primary",
  size: ButtonSize = "md",
  extra = "",
): string {
  return [
    "inline-flex select-none items-center justify-center gap-2 whitespace-nowrap rounded-full font-medium leading-none transition-[background-color,color,transform] duration-150 disabled:pointer-events-none",
    variant === "accent" ? "" : "disabled:opacity-45",
    variants[variant],
    sizes[size],
    extra,
  ]
    .filter(Boolean)
    .join(" ");
}

type ButtonProps = ButtonHTMLAttributes<HTMLButtonElement> & {
  variant?: ButtonVariant;
  size?: ButtonSize;
};

export function Button({ variant = "primary", size = "md", className = "", ...props }: ButtonProps) {
  return <button className={buttonClasses(variant, size, className)} {...props} />;
}
