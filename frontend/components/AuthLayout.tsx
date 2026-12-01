import Image from "next/image";
import Link from "next/link";
import Icon from "./Icons";

/**
 * Full-screen login / sign-up frame, after the owner's reference image (2026-12-01): the whole page is the
 * reference's deep navy (#082149) with soft round shapes; the brand and "Your Health, Our Priority" sit on
 * the left on large screens, and the form is a white card on the right with a light-blue wave at its foot.
 * Accent: the reference's sky blue (#a4d6f9) on "Connect" and "Priority".
 */
export default function AuthLayout({ title, subtitle, children }: { title: string; subtitle: string; children: React.ReactNode }) {
  return (
    <div className="app-shell auth-ground relative grid min-h-screen overflow-hidden lg:grid-cols-[0.85fr_1.15fr]">
      {/* Soft round shapes, as in the reference (decoration only). */}
      <span aria-hidden="true" className="pointer-events-none absolute -left-40 -top-56 h-[30rem] w-[30rem] rounded-full bg-[#133469]/70" />
      <span aria-hidden="true" className="pointer-events-none absolute -bottom-64 -left-48 h-[34rem] w-[34rem] rounded-full bg-[#1f4f9e]/45" />

      <aside className="relative hidden flex-col px-12 py-12 text-white lg:flex xl:px-16">
        <Brand />
        <div className="my-auto max-w-lg py-10">
          <p className="font-display text-5xl leading-[1.08] tracking-tight xl:text-6xl">
            <span className="text-[#a4d6f9]">Your</span> Health,
            <br />
            Our <span className="text-[#a4d6f9]">Priority</span>
          </p>
          <p className="mt-5 text-lg text-[#c9d8ee]">Seamless healthcare, all in one place.</p>
          <Heartbeat className="mt-12 w-full max-w-md [@media(max-height:720px)]:hidden" />
        </div>
        <p className="text-xs text-[#9fb4d4]">
          In an emergency, call <a href="tel:112" className="font-[650] text-white underline underline-offset-2">112</a> or an ambulance on{" "}
          <a href="tel:108" className="font-[650] text-white underline underline-offset-2">108</a>. Don&apos;t wait for an online booking.
        </p>
      </aside>

      <div className="relative flex items-center justify-center px-4 py-8 sm:px-8 lg:py-12">
        <div className="w-full max-w-[640px]">
          <div className="mb-5 flex items-center justify-between gap-3">
            {/* Back to the public home page (owner request 2026-11-28). A plain <a>: "/" is the static home page
                (a rewrite in next.config.ts, no app route), so it needs a full page load. */}
            <a
              href="/"
              className="inline-flex items-center gap-1.5 rounded-full border border-white/25 bg-white/10 px-3.5 py-1.5 text-sm font-medium text-white transition hover:bg-white/20"
            >
              <Icon name="arrow" className="h-4 w-4 rotate-180" />
              Home
            </a>
            {/* The brand for phones and tablets, where the left panel is hidden */}
            <span className="lg:hidden"><Brand small /></span>
          </div>
          <div className="relative overflow-hidden rounded-[1.75rem] bg-white px-5 pb-16 pt-8 shadow-2xl shadow-black/30 sm:px-10 sm:pt-10">
            <h1 className="text-center font-display text-3xl tracking-tight text-[#082149] sm:text-4xl">{title}</h1>
            <p className="mt-2 text-center text-[15px] text-[#3b4f6e]">{subtitle}</p>
            <div className="relative z-10 mt-7">{children}</div>
            {/* The light-blue wave at the foot of the card */}
            <svg aria-hidden="true" viewBox="0 0 640 60" preserveAspectRatio="none" className="pointer-events-none absolute inset-x-0 bottom-0 h-12 w-full">
              <path d="M0 22 C 160 60, 360 -8, 640 26 L640 60 L0 60 Z" fill="#e5eeff" />
            </svg>
          </div>
        </div>
      </div>
    </div>
  );
}

function Brand({ small = false }: { small?: boolean }) {
  return (
    <Link href="/" className="flex items-center gap-3" aria-label="MediConnect home">
      {/* The logo is made for light grounds, so it sits on a white tile (as in the app's sidebar). */}
      <span className={`flex shrink-0 items-center justify-center rounded-2xl bg-white ${small ? "h-9 w-9" : "h-14 w-14"}`}>
        <Image src="/logo-mark-clear.png" alt="" width={small ? 28 : 44} height={small ? 28 : 44} priority />
      </span>
      <span>
        <span className={`block font-display tracking-tight text-white ${small ? "text-xl" : "text-4xl"}`}>
          Medi<span className="text-[#a4d6f9]">Connect</span>
        </span>
        {!small && <span className="mt-0.5 block text-sm text-[#c9d8ee]">Connect · Care · Heal</span>}
      </span>
    </Link>
  );
}

/** A heartbeat line with soft plus marks (the reference's decoration, drawn so no photo is needed). */
function Heartbeat({ className = "" }: { className?: string }) {
  return (
    <svg aria-hidden="true" viewBox="0 0 440 150" fill="none" className={className}>
      {[[40, 40], [110, 98], [372, 30]].map(([x, y]) => (
        <path key={`${x}-${y}`} d={`M${x - 6} ${y - 18}h12v12h12v12h-12v12h-12v-12h-12v-12h12z`} fill="#3b67a8" opacity="0.35" />
      ))}
      <path d="M0 96 H150 L170 96 L188 40 L206 136 L224 70 L238 96 H440" stroke="#5784c8" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round" />
      <path d="M0 96 H150 L170 96 L188 40 L206 136 L224 70 L238 96 H440" stroke="#a4d6f9" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" opacity="0.7" />
    </svg>
  );
}

/** Text input with an icon on the left, as in the reference design. The label is kept for screen readers. */
export function IconInput({
  icon,
  label,
  trailing,
  ...props
}: { icon: string; label: string; trailing?: React.ReactNode } & React.InputHTMLAttributes<HTMLInputElement>) {
  return (
    <div className="relative">
      <label className="block">
        <span className="sr-only">{label}</span>
        <Icon name={icon} className="pointer-events-none absolute left-4 top-1/2 h-5 w-5 -translate-y-1/2 text-[#082149]" />
        <input
          {...props}
          className={`input rounded-xl border-[#d6deeb] py-3.5 pl-12 text-[15px] shadow-none placeholder:text-[#7487a6] ${trailing ? "pr-12" : ""}`}
        />
      </label>
      {/* Outside the <label>, so a button here doesn't become part of the input's name. */}
      {trailing && <span className="absolute right-2.5 top-1/2 -translate-y-1/2">{trailing}</span>}
    </div>
  );
}
