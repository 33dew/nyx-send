import type { CSSProperties } from "react";
import paths from "./icon-paths.json";

export type IconName = keyof typeof paths;

export function Icon({ name, size = 16, className, style }: { name: IconName; size?: number; className?: string; style?: CSSProperties }) {
  return (
    <svg
      className={className}
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={2}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      style={{ flex: "none", ...style }}
      dangerouslySetInnerHTML={{ __html: paths[name] }}
    />
  );
}

export function Logo({ size = 28 }: { size?: number }) {
  return (
    <span className="logo">
      <svg width={size} height={size} viewBox="0 0 32 32" aria-hidden="true">
        <rect width="32" height="32" rx="8" fill="var(--accent)" />
        <path d="M15.2 7.5a6.6 6.6 0 0 0 9.3 9.3A9.4 9.4 0 1 1 15.2 7.5Z" fill="#FFFFFF" />
        <path d="M23 6.2l.75 1.75 1.75.75-1.75.75L23 11.2l-.75-1.75-1.75-.75 1.75-.75z" fill="#FFFFFF" />
      </svg>
      <span className="logo-word">
        Nyx <span>Send</span>
      </span>
    </span>
  );
}
