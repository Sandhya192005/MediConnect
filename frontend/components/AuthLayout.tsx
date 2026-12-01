import Image from "next/image";
import Link from "next/link";
import Icon from "./Icons";

/**
 * Full-screen login / sign-up frame, after the owner's reference image (2026-12-01): the whole page is the
 * reference's deep navy (#082149) with soft round shapes; the brand and "Your Health, Our Priority" sit on
 * the left on large screens, and the form is a white card on the right with a light-blue wave at its foot.
 * Accent: the reference's sky blue (#a4d6f9) on "Connect" and "Priority". The stethoscope picture at the bottom left
 * (public/login-stethoscope.jpg) is cut from the owner's reference image itself.
 */
export default function AuthLayout({ title, subtitle, children }: { title: string; subtitle: string; children: React.ReactNode }) {
  return (
    <div className="app-shell auth-ground relative grid min-h-screen overflow-hidden lg:grid-cols-[0.85fr_1.15fr]">
      {/* Soft round shapes, as in the reference (decoration only). */}
      <span aria-hidden="true" className="pointer-events-none absolute -left-40 -top-56 h-[30rem] w-[30rem] rounded-full bg-[#133469]/70" />
      {/* The stethoscope on dark blue, from the reference: bottom left, fading into the navy at its top and right. */}
      <div
        aria-hidden="true"
        className="pointer-events-none absolute bottom-0 left-0 hidden w-[min(44vw,640px)] lg:block [@media(max-height:700px)]:hidden"
        style={{
          aspectRatio: "615 / 464",
          backgroundImage: "url(/login-stethoscope.jpg)",
          backgroundSize: "cover",
          maskImage: "linear-gradient(to bottom, transparent 0%, #000 35%), linear-gradient(to left, transparent 0%, #000 25%)",
          maskComposite: "intersect",
          WebkitMaskImage: "linear-gradient(to bottom, transparent 0%, #000 35%), linear-gradient(to left, transparent 0%, #000 25%)",
          WebkitMaskComposite: "source-in",
        }}
      />

      <aside className="relative hidden flex-col px-12 py-12 text-white lg:flex xl:px-16">
        <Brand />
        <div className="relative mb-auto mt-[14vh] max-w-lg">
          <p className="font-display text-5xl leading-[1.08] tracking-tight xl:text-6xl">
            <span className="text-[#a4d6f9]">Your</span> Health,
            <br />
            Our <span className="text-[#a4d6f9]">Priority</span>
          </p>
          <p className="mt-5 text-lg text-[#c9d8ee]">Seamless healthcare, all in one place.</p>
        </div>
        <p className="relative text-xs text-white/85 [text-shadow:0_1px_2px_rgba(0,0,0,0.5)]">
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
